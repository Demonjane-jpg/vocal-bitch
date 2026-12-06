"""Authenticated local FastAPI server for vb-ai-worker."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import hmac
import json
import secrets
import socket
from typing import Callable, Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
import uvicorn

from . import __version__
from .backends.audio_export import transcode_audio
from .backends.lyric_tools import analyze_lyrics
from .backends.music_router import (
    SongGenerationRequest,
    submit_cover_remix,
    submit_section_inpaint,
    submit_song_extension,
    submit_song_generation,
)
from .backends.sound_and_speech import (
    KOKORO_VOICES,
    build_lyric_visual_timeline,
    generate_sound_effect,
    synthesize_speech,
)
from .backends.stem_separator import separate_stems_async
from .backends.vocal_enhancer import enhance_vocal_wav
from .downloader import remove_installed_model, start_model_download
from .hardware import probe_hardware
from .job_queue import JobQueue
from .lora_manager import LoraManager, submit_lora_training
from .model_manager import ModelManager
from .producer_agent import ProducerAgent
from .voice_profiles import (
    SYNTHETIC_VOCALISTS,
    VoiceProfileManager,
    submit_voice_conversion,
    transform_voice_character,
)


def _key_err_msg(exc: KeyError) -> str:
    return str(exc.args[0]) if exc.args else str(exc)


class DownloadBody(BaseModel):
    acknowledge_non_commercial: bool = False


class LyricsAnalyzeBody(BaseModel):
    lyrics: str = Field(max_length=200000)


class LyricsGenerateBody(BaseModel):
    topic: str = Field(min_length=1, max_length=4000)
    genre: str = Field(default="Modern Pop", max_length=128)
    mood: str = Field(default="emotional, anthemic", max_length=256)
    tempo_bpm: float = Field(default=120.0, ge=20.0, le=300.0, allow_inf_nan=False)
    musical_key: str = Field(default="A Minor", max_length=64)
    structure: str = Field(
        default="Verse 1, Pre-Chorus, Chorus, Verse 2, Chorus, Bridge, Final Chorus",
        max_length=512,
    )
    existing_lyrics: str = Field(default="", max_length=20000)


class EnhanceVocalBody(BaseModel):
    input_wav_path: str = Field(min_length=1, max_length=4096)
    output_path: str = Field(min_length=1, max_length=4096)
    mode: str = Field(default="auto", max_length=32)
    strength: float = Field(default=0.78, ge=0.0, le=1.0, allow_inf_nan=False)
    denoise: bool = True
    target_rms_db: float = Field(default=-18.0, ge=-28.0, le=-10.0, allow_inf_nan=False)
    ceiling_db: float = Field(default=-1.5, ge=-6.0, le=-0.2, allow_inf_nan=False)


class VoiceTransformBody(BaseModel):
    source_wav_path: str = Field(min_length=1, max_length=4096)
    target_id: str = Field(min_length=1, max_length=128)
    output_path: str = Field(min_length=1, max_length=4096)
    pitch_shift_semitones: int = Field(default=0, ge=-24, le=24)
    formant_shift_semitones: Optional[float] = Field(default=None, ge=-8.0, le=8.0, allow_inf_nan=False)


class SongGenerateBody(BaseModel):
    model_id: str = Field(min_length=1, max_length=128)
    prompt: str = Field(min_length=1, max_length=8000)
    lyrics: str = Field(default="", max_length=100000)
    negative_prompt: str = Field(default="", max_length=4000)
    duration_sec: int = Field(default=30, ge=5, le=600)
    tempo_bpm: float = Field(default=120.0, ge=20.0, le=300.0, allow_inf_nan=False)
    musical_key: str = Field(default="C Minor", max_length=64)
    seed: Optional[int] = Field(default=None, ge=0, le=2**31 - 1)
    output_path: Optional[str] = Field(default=None, max_length=4096)
    acknowledge_non_commercial: bool = False


class VoiceProfileCreateBody(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    style_variant: str = Field(default="natural", max_length=64)
    consent_confirmed: bool = False
    owner_declaration: str = Field(default="", max_length=2000)
    reference_wav_path: Optional[str] = Field(default=None, max_length=4096)
    tags: Optional[list[str]] = None


class AnalyzeReferenceBody(BaseModel):
    wav_path: str = Field(min_length=1, max_length=4096)


class VoiceConvertBody(BaseModel):
    source_wav_path: str = Field(min_length=1, max_length=4096)
    target_id: str = Field(min_length=1, max_length=128)
    model_id: str = Field(default="seed-vc-singing", min_length=1, max_length=128)
    pitch_shift_semitones: int = Field(default=0, ge=-24, le=24)
    acknowledge_non_commercial: bool = False


class StemSeparateBody(BaseModel):
    source_wav_path: str = Field(min_length=1, max_length=4096)
    output_dir: str = Field(min_length=1, max_length=4096)
    mode: str = Field(default="dsp_fast", max_length=32)


class TranscodeAudioBody(BaseModel):
    input_wav_path: str = Field(min_length=1, max_length=4096)
    output_path: str = Field(min_length=1, max_length=4096)
    format: str = Field(min_length=1, max_length=16)
    bitrate_kbps: int = Field(default=320, ge=32, le=1411)
    bit_depth: int = Field(default=24, ge=16, le=32)
    metadata: Optional[dict[str, str]] = None


class ExtendSongBody(BaseModel):
    model_id: str = Field(default="acestep-v15-xl-turbo", min_length=1, max_length=128)
    source_wav_path: str = Field(min_length=1, max_length=4096)
    direction: Literal["append", "prepend"] = "append"
    duration_sec: int = Field(default=30, ge=1, le=300)
    prompt: str = Field(default="", max_length=4000)
    lyrics: str = Field(default="", max_length=100000)
    output_path: Optional[str] = Field(default=None, max_length=4096)
    acknowledge_non_commercial: bool = False


class InpaintSectionBody(BaseModel):
    model_id: str = Field(default="acestep-v15-xl-turbo", min_length=1, max_length=128)
    source_wav_path: str = Field(min_length=1, max_length=4096)
    start_sec: float = Field(ge=0.0, allow_inf_nan=False)
    end_sec: float = Field(gt=0.0, allow_inf_nan=False)
    prompt: str = Field(default="", max_length=4000)
    lyrics: str = Field(default="", max_length=100000)
    output_path: Optional[str] = Field(default=None, max_length=4096)
    acknowledge_non_commercial: bool = False


class CoverRemixBody(BaseModel):
    model_id: str = Field(default="acestep-v15-xl-turbo", min_length=1, max_length=128)
    source_wav_path: str = Field(min_length=1, max_length=4096)
    style_strength: float = Field(default=0.65, ge=0.0, le=1.0, allow_inf_nan=False)
    prompt: str = Field(default="", max_length=4000)
    lyrics: str = Field(default="", max_length=100000)
    output_path: Optional[str] = Field(default=None, max_length=4096)
    acknowledge_non_commercial: bool = False


class LoraCreateBody(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    base_model_id: str = Field(default="acestep-v15-xl-sft", min_length=1, max_length=128)
    rights_confirmed: bool = False
    owner_declaration: str = Field(default="", max_length=2000)
    style_tags: Optional[list[str]] = None


class LoraAuditDatasetBody(BaseModel):
    wav_paths: list[str] = Field(min_length=1, max_length=2000)


class LoraTrainBody(BaseModel):
    epochs: int = Field(default=10, ge=1, le=500)
    rank: int = Field(default=16, ge=1, le=256)
    learning_rate: float = Field(default=1e-4, gt=0.0, le=1.0, allow_inf_nan=False)
    acknowledge_non_commercial: bool = False


class ProducerChatBody(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    project_context: Optional[dict] = None


class SoundGenerateBody(BaseModel):
    preset: str = Field(default="drum_loop", max_length=64)
    duration_sec: float = Field(default=4.0, gt=0.0, le=30.0, allow_inf_nan=False)
    tempo_bpm: float = Field(default=120.0, gt=0.0, le=300.0, allow_inf_nan=False)
    output_path: str = Field(min_length=1, max_length=4096)
    mode: str = Field(default="procedural_dsp", max_length=32)
    seed: Optional[int] = Field(default=None, ge=0, le=2**31 - 1)
    prompt: Optional[str] = Field(default=None, max_length=2000)


class SpeechSynthesizeBody(BaseModel):
    text: str = Field(min_length=1, max_length=20000)
    output_path: str = Field(min_length=1, max_length=4096)
    rate: int = Field(default=0, ge=-10, le=10)
    mode: str = Field(default="system_tts", max_length=32)
    voice: str = Field(default="af_heart", max_length=64)


class VisualTimelineBody(BaseModel):
    wav_path: str = Field(min_length=1, max_length=4096)
    lyrics_text: str = Field(default="", max_length=200000)


def create_app(
    expected_token: str,
    model_manager: ModelManager | None = None,
    profile_manager: VoiceProfileManager | None = None,
    lora_manager: LoraManager | None = None,
    on_ready: Optional[Callable[[], None]] = None,
) -> FastAPI:
    if not isinstance(expected_token, str) or not expected_token.strip():
        raise ValueError("expected_token must be a non-empty string.")
    expected_header_bytes = f"Bearer {expected_token}".encode("utf-8")

    mgr = model_manager or ModelManager()
    profiles = profile_manager or VoiceProfileManager()
    loras = lora_manager or LoraManager()
    producer = ProducerAgent(model_manager=mgr)
    jobs = JobQueue()

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if on_ready is not None:
            on_ready()
        try:
            yield
        finally:
            await jobs.shutdown()

    app = FastAPI(
        title="Vocal Bitch Local AI Worker",
        version=__version__,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )

    def require_auth(authorization: Optional[str] = Header(default=None)) -> None:
        if not authorization:
            raise HTTPException(status_code=401, detail="Unauthorized")
        auth_bytes = authorization.encode("utf-8")
        if not hmac.compare_digest(auth_bytes, expected_header_bytes):
            raise HTTPException(status_code=401, detail="Unauthorized")

    @app.get("/health")
    async def health(_: None = Depends(require_auth)) -> dict:
        return {"ok": True, "version": __version__}

    @app.get("/hardware")
    def hardware(_: None = Depends(require_auth)) -> dict:
        return probe_hardware().to_dict()

    @app.get("/models")
    def models(capability: str | None = None, installed_only: bool = False, _: None = Depends(require_auth)) -> dict:
        if capability:
            items = mgr.find_by_capability(capability, installed_only=installed_only)
        else:
            items = mgr.list_models()
            if installed_only:
                items = [m for m in items if m["installed"]]
        return {"models_dir": str(mgr.models_dir), "models": items}

    @app.post("/models/{model_id}/download")
    async def download_model(model_id: str, body: DownloadBody, _: None = Depends(require_auth)) -> dict:
        try:
            rec = start_model_download(mgr, jobs, model_id, body.acknowledge_non_commercial)
            return {"job_id": rec.id, "status": rec.status.value}
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.delete("/models/{model_id}")
    async def delete_model(model_id: str, _: None = Depends(require_auth)) -> dict:
        try:
            removed = await asyncio.to_thread(remove_installed_model, mgr, model_id, jobs)
            return {"removed": removed}
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=_key_err_msg(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Failed to remove model directory: {exc}") from exc

    @app.post("/lyrics/analyze")
    def lyrics_analyze(body: LyricsAnalyzeBody, _: None = Depends(require_auth)) -> dict:
        return analyze_lyrics(body.lyrics)

    @app.post("/lyrics/generate")
    def lyrics_generate(body: LyricsGenerateBody, _: None = Depends(require_auth)) -> dict:
        try:
            return producer.generate_lyrics(
                topic=body.topic,
                genre=body.genre,
                mood=body.mood,
                tempo_bpm=body.tempo_bpm,
                musical_key=body.musical_key,
                structure=body.structure,
                existing_lyrics=body.existing_lyrics,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/audio/enhance-vocal")
    def audio_enhance_vocal(body: EnhanceVocalBody, _: None = Depends(require_auth)) -> dict:
        try:
            return enhance_vocal_wav(
                mgr=mgr,
                input_wav_path=body.input_wav_path,
                output_path=body.output_path,
                mode=body.mode,
                strength=body.strength,
                denoise=body.denoise,
                target_rms_db=body.target_rms_db,
                ceiling_db=body.ceiling_db,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (RuntimeError, OSError) as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/generate/song")
    async def generate_song(body: SongGenerateBody, _: None = Depends(require_auth)) -> dict:
        req = SongGenerationRequest(
            model_id=body.model_id,
            prompt=body.prompt,
            lyrics=body.lyrics,
            negative_prompt=body.negative_prompt,
            duration_sec=body.duration_sec,
            tempo_bpm=body.tempo_bpm,
            musical_key=body.musical_key,
            seed=body.seed,
            output_path=body.output_path,
            acknowledge_non_commercial=body.acknowledge_non_commercial,
        )
        try:
            # Pre-check installed state off-loop; submit_song_generation itself attaches onto running loop.
            await asyncio.to_thread(mgr.is_installed, req.model_id)
            return submit_song_generation(mgr, jobs, req)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/jobs")
    async def list_jobs(_: None = Depends(require_auth)) -> dict:
        return {"jobs": jobs.list_jobs()}

    @app.get("/jobs/{job_id}")
    async def get_job(job_id: str, _: None = Depends(require_auth)) -> dict:
        job = jobs.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return job

    @app.post("/jobs/{job_id}/cancel")
    async def cancel_job(job_id: str, _: None = Depends(require_auth)) -> dict:
        return {"cancelled": jobs.cancel(job_id)}

    @app.get("/voice-profiles")
    def list_voice_profiles(_: None = Depends(require_auth)) -> dict:
        return {
            "profiles_dir": str(profiles.profiles_dir),
            "profiles": profiles.list_profiles(),
        }

    @app.post("/voice-profiles")
    def create_voice_profile(body: VoiceProfileCreateBody, _: None = Depends(require_auth)) -> dict:
        try:
            created = profiles.create_profile(
                name=body.name,
                style_variant=body.style_variant,
                consent_confirmed=body.consent_confirmed,
                owner_declaration=body.owner_declaration,
                reference_wav_path=body.reference_wav_path,
                tags=body.tags,
            )
            return {"profile": created}
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Storage error: {exc}") from exc

    @app.delete("/voice-profiles/{profile_id}")
    def delete_voice_profile(profile_id: str, _: None = Depends(require_auth)) -> dict:
        removed = profiles.delete_profile(profile_id)
        if not removed:
            raise HTTPException(status_code=404, detail="Voice profile not found")
        return {"removed": True}

    @app.post("/voice-profiles/{profile_id}/analyze-reference")
    def analyze_voice_reference(
        profile_id: str, body: AnalyzeReferenceBody, _: None = Depends(require_auth)
    ) -> dict:
        try:
            updated = profiles.attach_reference_analysis(profile_id, body.wav_path)
            return {"profile": updated}
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=_key_err_msg(exc)) from exc
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Storage error: {exc}") from exc

    @app.get("/synthetic-vocalists")
    async def list_synthetic_vocalists(_: None = Depends(require_auth)) -> dict:
        return {"vocalists": SYNTHETIC_VOCALISTS}

    @app.post("/voice-profiles/convert")
    async def convert_voice(body: VoiceConvertBody, _: None = Depends(require_auth)) -> dict:
        try:
            await asyncio.to_thread(mgr.is_installed, body.model_id)
            return submit_voice_conversion(
                mgr=mgr,
                jobs=jobs,
                profile_mgr=profiles,
                source_wav_path=body.source_wav_path,
                target_id=body.target_id,
                model_id=body.model_id,
                pitch_shift_semitones=body.pitch_shift_semitones,
                acknowledge_non_commercial=body.acknowledge_non_commercial,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=_key_err_msg(exc)) from exc
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/voice-profiles/transform")
    def transform_voice(body: VoiceTransformBody, _: None = Depends(require_auth)) -> dict:
        try:
            return transform_voice_character(
                profile_mgr=profiles,
                source_wav_path=body.source_wav_path,
                target_id=body.target_id,
                output_path=body.output_path,
                pitch_shift_semitones=body.pitch_shift_semitones,
                formant_shift_override=body.formant_shift_semitones,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=_key_err_msg(exc)) from exc
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (RuntimeError, OSError) as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/stems/separate")
    async def stems_separate(body: StemSeparateBody, _: None = Depends(require_auth)) -> dict:
        try:
            return await separate_stems_async(
                mgr=mgr,
                jobs=jobs,
                source_wav_path=body.source_wav_path,
                output_dir=body.output_dir,
                mode=body.mode,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Stem write failed: {exc}") from exc

    @app.post("/audio/transcode")
    def audio_transcode(body: TranscodeAudioBody, _: None = Depends(require_auth)) -> dict:
        try:
            return transcode_audio(
                input_wav_path=body.input_wav_path,
                output_path=body.output_path,
                fmt=body.format,
                bitrate_kbps=body.bitrate_kbps,
                metadata=body.metadata,
                bit_depth=body.bit_depth,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (RuntimeError, OSError) as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/generate/extend")
    async def generate_extend(body: ExtendSongBody, _: None = Depends(require_auth)) -> dict:
        try:
            await asyncio.to_thread(mgr.is_installed, body.model_id)
            return submit_song_extension(
                mgr=mgr,
                jobs=jobs,
                model_id=body.model_id,
                source_wav_path=body.source_wav_path,
                direction=body.direction,
                duration_sec=body.duration_sec,
                prompt=body.prompt,
                lyrics=body.lyrics,
                output_path=body.output_path,
                acknowledge_non_commercial=body.acknowledge_non_commercial,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/generate/inpaint")
    async def generate_inpaint(body: InpaintSectionBody, _: None = Depends(require_auth)) -> dict:
        try:
            await asyncio.to_thread(mgr.is_installed, body.model_id)
            return submit_section_inpaint(
                mgr=mgr,
                jobs=jobs,
                model_id=body.model_id,
                source_wav_path=body.source_wav_path,
                start_sec=body.start_sec,
                end_sec=body.end_sec,
                prompt=body.prompt,
                lyrics=body.lyrics,
                output_path=body.output_path,
                acknowledge_non_commercial=body.acknowledge_non_commercial,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/generate/cover")
    async def generate_cover(body: CoverRemixBody, _: None = Depends(require_auth)) -> dict:
        try:
            await asyncio.to_thread(mgr.is_installed, body.model_id)
            return submit_cover_remix(
                mgr=mgr,
                jobs=jobs,
                model_id=body.model_id,
                source_wav_path=body.source_wav_path,
                style_strength=body.style_strength,
                prompt=body.prompt,
                lyrics=body.lyrics,
                output_path=body.output_path,
                acknowledge_non_commercial=body.acknowledge_non_commercial,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/lora")
    def list_lora_projects(_: None = Depends(require_auth)) -> dict:
        return {"lora_dir": str(loras.lora_dir), "projects": loras.list_projects()}

    @app.post("/lora")
    def create_lora_project(body: LoraCreateBody, _: None = Depends(require_auth)) -> dict:
        try:
            proj = loras.create_project(
                name=body.name,
                base_model_id=body.base_model_id,
                rights_confirmed=body.rights_confirmed,
                owner_declaration=body.owner_declaration,
                style_tags=body.style_tags,
            )
            return {"project": proj}
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Storage error: {exc}") from exc

    @app.post("/lora/{project_id}/audit-dataset")
    def audit_lora(project_id: str, body: LoraAuditDatasetBody, _: None = Depends(require_auth)) -> dict:
        try:
            updated = loras.attach_dataset_audit(project_id, body.wav_paths)
            return {"project": updated}
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=_key_err_msg(exc)) from exc
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Storage error: {exc}") from exc

    @app.post("/lora/{project_id}/train")
    async def train_lora(project_id: str, body: LoraTrainBody, _: None = Depends(require_auth)) -> dict:
        try:
            return submit_lora_training(
                mgr=mgr,
                jobs=jobs,
                lora_mgr=loras,
                project_id=project_id,
                epochs=body.epochs,
                rank=body.rank,
                learning_rate=body.learning_rate,
                acknowledge_non_commercial=body.acknowledge_non_commercial,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=_key_err_msg(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/lora/{project_id}")
    def delete_lora(project_id: str, _: None = Depends(require_auth)) -> dict:
        if not loras.delete_project(project_id):
            raise HTTPException(status_code=404, detail="LoRA project not found")
        return {"removed": True}

    @app.get("/producer/status")
    def producer_status(_: None = Depends(require_auth)) -> dict:
        return producer.get_status()

    @app.post("/producer/chat")
    def producer_chat(body: ProducerChatBody, _: None = Depends(require_auth)) -> dict:
        try:
            return producer.chat(body.message, body.project_context)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/producer/history")
    def producer_history(_: None = Depends(require_auth)) -> dict:
        return {"history": producer.get_history()}

    @app.delete("/producer/history")
    def producer_clear(_: None = Depends(require_auth)) -> dict:
        producer.clear_history()
        return {"cleared": True}

    @app.post("/sounds/generate")
    def sounds_generate(body: SoundGenerateBody, _: None = Depends(require_auth)) -> dict:
        try:
            return generate_sound_effect(
                mgr=mgr,
                preset=body.preset,
                duration_sec=body.duration_sec,
                tempo_bpm=body.tempo_bpm,
                output_path=body.output_path,
                mode=body.mode,
                seed=body.seed,
                prompt=body.prompt,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (RuntimeError, OSError) as exc:
            raise HTTPException(status_code=500, detail=f"Audio generation error: {exc}") from exc

    @app.get("/speech/voices")
    def speech_voices(_: None = Depends(require_auth)) -> dict:
        return {
            "kokoro_installed": mgr.is_installed("kokoro-v1-onnx"),
            "voices": KOKORO_VOICES,
        }

    @app.post("/speech/synthesize")
    def speech_synthesize(body: SpeechSynthesizeBody, _: None = Depends(require_auth)) -> dict:
        try:
            return synthesize_speech(
                mgr=mgr,
                text=body.text,
                output_path=body.output_path,
                rate=body.rate,
                mode=body.mode,
                voice=body.voice,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (RuntimeError, OSError) as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/visuals/timeline")
    def visuals_timeline(body: VisualTimelineBody, _: None = Depends(require_auth)) -> dict:
        try:
            return build_lyric_visual_timeline(wav_path=body.wav_path, lyrics_text=body.lyrics_text)
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return app


def main() -> None:
    token = secrets.token_hex(24)
    # Keep listening socket bound across uvicorn startup to eliminate TOCTOU port hijack race.
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    sock.setblocking(False)
    port = sock.getsockname()[1]

    def _emit_ready() -> None:
        print(json.dumps({"ready": True, "port": port, "token": token, "version": __version__}), flush=True)

    app = create_app(token, on_ready=_emit_ready)
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    try:
        asyncio.run(server.serve(sockets=[sock]))
    finally:
        try:
            sock.close()
        except OSError:
            pass


if __name__ == "__main__":
    main()
