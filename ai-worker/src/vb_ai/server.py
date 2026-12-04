"""Authenticated local FastAPI server for vb-ai-worker."""

from __future__ import annotations

import json
import secrets
import socket
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel
import uvicorn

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
    build_lyric_visual_timeline,
    generate_sound_effect,
    synthesize_speech,
)
from .backends.stem_separator import separate_stems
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
)


class DownloadBody(BaseModel):
    acknowledge_non_commercial: bool = False


class LyricsAnalyzeBody(BaseModel):
    lyrics: str


class SongGenerateBody(BaseModel):
    model_id: str
    prompt: str
    lyrics: str = ""
    negative_prompt: str = ""
    duration_sec: int = 120
    tempo_bpm: float = 120.0
    musical_key: str = "C Minor"
    seed: Optional[int] = None
    acknowledge_non_commercial: bool = False


class VoiceProfileCreateBody(BaseModel):
    name: str
    style_variant: str = "natural"
    consent_confirmed: bool = False
    owner_declaration: str = ""
    reference_wav_path: Optional[str] = None
    tags: Optional[list[str]] = None


class AnalyzeReferenceBody(BaseModel):
    wav_path: str


class VoiceConvertBody(BaseModel):
    source_wav_path: str
    target_id: str
    model_id: str = "seed-vc-singing"
    pitch_shift_semitones: int = 0


class StemSeparateBody(BaseModel):
    source_wav_path: str
    output_dir: str
    mode: str = "dsp_fast"


class TranscodeAudioBody(BaseModel):
    input_wav_path: str
    output_path: str
    format: str
    bitrate_kbps: int = 320
    metadata: Optional[dict[str, str]] = None


class ExtendSongBody(BaseModel):
    model_id: str = "acestep-v15-xl-turbo"
    source_wav_path: str
    direction: str = "append"
    duration_sec: int = 30
    prompt: str = ""
    lyrics: str = ""
    acknowledge_non_commercial: bool = False


class InpaintSectionBody(BaseModel):
    model_id: str = "acestep-v15-xl-turbo"
    source_wav_path: str
    start_sec: float
    end_sec: float
    prompt: str = ""
    lyrics: str = ""
    acknowledge_non_commercial: bool = False


class CoverRemixBody(BaseModel):
    model_id: str = "acestep-v15-xl-turbo"
    source_wav_path: str
    style_strength: float = 0.65
    prompt: str = ""
    lyrics: str = ""
    acknowledge_non_commercial: bool = False


class LoraCreateBody(BaseModel):
    name: str
    base_model_id: str = "acestep-v15-xl-sft"
    rights_confirmed: bool = False
    owner_declaration: str = ""
    style_tags: Optional[list[str]] = None


class LoraAuditDatasetBody(BaseModel):
    wav_paths: list[str]


class LoraTrainBody(BaseModel):
    epochs: int = 10
    rank: int = 16
    learning_rate: float = 1e-4


class ProducerChatBody(BaseModel):
    message: str
    project_context: Optional[dict] = None


class SoundGenerateBody(BaseModel):
    preset: str = "drum_loop"
    duration_sec: float = 4.0
    tempo_bpm: float = 120.0
    output_path: str
    mode: str = "procedural_dsp"


class SpeechSynthesizeBody(BaseModel):
    text: str
    output_path: str
    rate: int = 0
    mode: str = "system_tts"


class VisualTimelineBody(BaseModel):
    wav_path: str
    lyrics_text: str = ""


def create_app(
    expected_token: str,
    model_manager: ModelManager | None = None,
    profile_manager: VoiceProfileManager | None = None,
    lora_manager: LoraManager | None = None,
) -> FastAPI:
    app = FastAPI(title="Vocal Bitch Local AI Worker", version="0.6.0")
    mgr = model_manager or ModelManager()
    profiles = profile_manager or VoiceProfileManager()
    loras = lora_manager or LoraManager()
    producer = ProducerAgent()
    jobs = JobQueue()

    def require_auth(authorization: Optional[str] = Header(default=None)) -> None:
        if not authorization or authorization != f"Bearer {expected_token}":
            raise HTTPException(status_code=401, detail="Unauthorized")

    @app.get("/health")
    def health(_: None = Depends(require_auth)) -> dict:
        return {"ok": True, "version": "0.6.0"}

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
    def download_model(model_id: str, body: DownloadBody, _: None = Depends(require_auth)) -> dict:
        try:
            rec = start_model_download(mgr, jobs, model_id, body.acknowledge_non_commercial)
            return {"job_id": rec.id, "status": rec.status.value}
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

    @app.delete("/models/{model_id}")
    def delete_model(model_id: str, _: None = Depends(require_auth)) -> dict:
        removed = remove_installed_model(mgr, model_id)
        return {"removed": removed}

    @app.post("/lyrics/analyze")
    def lyrics_analyze(body: LyricsAnalyzeBody, _: None = Depends(require_auth)) -> dict:
        return analyze_lyrics(body.lyrics)

    @app.post("/generate/song")
    def generate_song(body: SongGenerateBody, _: None = Depends(require_auth)) -> dict:
        req = SongGenerationRequest(
            model_id=body.model_id,
            prompt=body.prompt,
            lyrics=body.lyrics,
            negative_prompt=body.negative_prompt,
            duration_sec=body.duration_sec,
            tempo_bpm=body.tempo_bpm,
            musical_key=body.musical_key,
            seed=body.seed,
            acknowledge_non_commercial=body.acknowledge_non_commercial,
        )
        return submit_song_generation(mgr, jobs, req)

    @app.get("/jobs")
    def list_jobs(_: None = Depends(require_auth)) -> dict:
        return {"jobs": jobs.list_jobs()}

    @app.get("/jobs/{job_id}")
    def get_job(job_id: str, _: None = Depends(require_auth)) -> dict:
        job = jobs.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return job

    @app.post("/jobs/{job_id}/cancel")
    def cancel_job(job_id: str, _: None = Depends(require_auth)) -> dict:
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
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/synthetic-vocalists")
    def list_synthetic_vocalists(_: None = Depends(require_auth)) -> dict:
        return {"vocalists": SYNTHETIC_VOCALISTS}

    @app.post("/voice-profiles/convert")
    async def convert_voice(body: VoiceConvertBody, _: None = Depends(require_auth)) -> dict:
        try:
            return submit_voice_conversion(
                mgr=mgr,
                jobs=jobs,
                profile_mgr=profiles,
                source_wav_path=body.source_wav_path,
                target_id=body.target_id,
                model_id=body.model_id,
                pitch_shift_semitones=body.pitch_shift_semitones,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/stems/separate")
    async def stems_separate(body: StemSeparateBody, _: None = Depends(require_auth)) -> dict:
        try:
            return separate_stems(
                mgr=mgr,
                jobs=jobs,
                source_wav_path=body.source_wav_path,
                output_dir=body.output_dir,
                mode=body.mode,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/audio/transcode")
    def audio_transcode(body: TranscodeAudioBody, _: None = Depends(require_auth)) -> dict:
        try:
            return transcode_audio(
                input_wav_path=body.input_wav_path,
                output_path=body.output_path,
                fmt=body.format,
                bitrate_kbps=body.bitrate_kbps,
                metadata=body.metadata,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/generate/extend")
    async def generate_extend(body: ExtendSongBody, _: None = Depends(require_auth)) -> dict:
        try:
            return submit_song_extension(
                mgr=mgr,
                jobs=jobs,
                model_id=body.model_id,
                source_wav_path=body.source_wav_path,
                direction=body.direction,
                duration_sec=body.duration_sec,
                prompt=body.prompt,
                lyrics=body.lyrics,
                acknowledge_non_commercial=body.acknowledge_non_commercial,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/generate/inpaint")
    async def generate_inpaint(body: InpaintSectionBody, _: None = Depends(require_auth)) -> dict:
        try:
            return submit_section_inpaint(
                mgr=mgr,
                jobs=jobs,
                model_id=body.model_id,
                source_wav_path=body.source_wav_path,
                start_sec=body.start_sec,
                end_sec=body.end_sec,
                prompt=body.prompt,
                lyrics=body.lyrics,
                acknowledge_non_commercial=body.acknowledge_non_commercial,
            )
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/generate/cover")
    async def generate_cover(body: CoverRemixBody, _: None = Depends(require_auth)) -> dict:
        try:
            return submit_cover_remix(
                mgr=mgr,
                jobs=jobs,
                model_id=body.model_id,
                source_wav_path=body.source_wav_path,
                style_strength=body.style_strength,
                prompt=body.prompt,
                lyrics=body.lyrics,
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

    @app.post("/lora/{project_id}/audit-dataset")
    def audit_lora(project_id: str, body: LoraAuditDatasetBody, _: None = Depends(require_auth)) -> dict:
        try:
            updated = loras.attach_dataset_audit(project_id, body.wav_paths)
            return {"project": updated}
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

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
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/lora/{project_id}")
    def delete_lora(project_id: str, _: None = Depends(require_auth)) -> dict:
        if not loras.delete_project(project_id):
            raise HTTPException(status_code=404, detail="LoRA project not found")
        return {"removed": True}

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
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/speech/synthesize")
    def speech_synthesize(body: SpeechSynthesizeBody, _: None = Depends(require_auth)) -> dict:
        try:
            return synthesize_speech(
                mgr=mgr,
                text=body.text,
                output_path=body.output_path,
                rate=body.rate,
                mode=body.mode,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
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
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()

    app = create_app(token)
    print(json.dumps({"ready": True, "port": port, "token": token, "version": "0.6.0"}), flush=True)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
