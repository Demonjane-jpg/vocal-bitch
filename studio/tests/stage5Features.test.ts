import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  exportPortablePackage,
  importPortablePackage,
  validateProjectIntegrity
} from '../src/main/portablePackage';
import { PROJECT_TEMPLATES } from '../src/shared/projectTemplates';
import { createDefaultProject } from '../src/shared/projectTypes';
import { WIDGET_REGISTRY } from '../src/renderer/workspace/widgetRegistry';

describe('Stage 5 Studio Features', () => {
  it('provides 6 valid genre & workflow project templates', () => {
    expect(PROJECT_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const tpl of PROJECT_TEMPLATES) {
      const proj = tpl.build();
      expect(proj.tracks.length).toBeGreaterThanOrEqual(3);
      expect(proj.tempoBpm).toBe(tpl.tempoBpm);
      expect(proj.musicalKey).toBe(tpl.musicalKey);
    }
  });

  it('exports, verifies SHA-256 integrity, detects tampering, and imports portable .vbpkg bundles', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vb_s5_pkg_'));
    try {
      const srcDir = path.join(tmpRoot, 'source_proj');
      const pkgDir = path.join(tmpRoot, 'exported.vbpkg');
      const dstDir = path.join(tmpRoot, 'restored_proj');
      fs.mkdirSync(path.join(srcDir, 'audio', 'originals'), { recursive: true });

      const dummyAudio = path.join(srcDir, 'audio', 'originals', 'lead.wav');
      fs.writeFileSync(dummyAudio, Buffer.from('RIFF_STAGE5_TEST_AUDIO_BYTES'));

      const proj = createDefaultProject('Portable Test Song');
      proj.assets['src_1'] = {
        sourceId: 'src_1',
        name: 'lead.wav',
        relativePath: path.join('audio', 'originals', 'lead.wav'),
        absolutePath: dummyAudio,
        sampleRate: 48000,
        originalSampleRate: 48000,
        frameCount: 48000,
        isOriginalRecording: true,
        createdAt: new Date().toISOString()
      };

      const exported = exportPortablePackage(proj, srcDir, pkgDir);
      expect(exported.assetCount).toBe(1);
      expect(fs.existsSync(exported.manifestPath)).toBe(true);

      const intact = validateProjectIntegrity(pkgDir);
      expect(intact.ok).toBe(true);
      expect(intact.verifiedCount).toBe(1);
      expect(intact.missingAssets).toEqual([]);
      expect(intact.corruptedAssets).toEqual([]);

      const imported = importPortablePackage(pkgDir, dstDir);
      expect(imported.integrity.ok).toBe(true);
      expect(imported.project.name).toBe('Portable Test Song');
      expect(imported.project.assets['src_1'].absolutePath.startsWith(dstDir)).toBe(true);

      // Tamper bundled audio and verify SHA-256 corruption check catches it cleanly
      const bundledFile = path.join(pkgDir, 'audio', 'originals', 'src_1_lead.wav');
      fs.writeFileSync(bundledFile, Buffer.from('CORRUPTED_BYTES'));
      const tampered = validateProjectIntegrity(pkgDir);
      expect(tampered.ok).toBe(false);
      expect(tampered.corruptedAssets.length).toBe(1);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('registers all 28 Stage 1-5 widgets cleanly', () => {
    const keys = Object.keys(WIDGET_REGISTRY);
    expect(keys.length).toBeGreaterThanOrEqual(28);
    expect(keys).toEqual(
      expect.arrayContaining(['ai_producer', 'lora_studio', 'vocal_practice', 'project_templates'])
    );
  });
});
