import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const workflow = name => readFileSync(new URL('../../.github/workflows/' + name + '.yml', import.meta.url), 'utf8');
for (const name of ['release-candidate', 'publish-release']) {
  test(name + ' isolates build credentials and pins every action', () => {
    const yaml = workflow(name);
    for (const [, ref] of yaml.matchAll(/uses:\s+(\S+)/g)) assert.match(ref, /@[a-f0-9]{40}$/);
    const [build, publish] = yaml.split('\n  publish:\n');
    assert.doesNotMatch(build, /: write|github\.token|secrets\.|docker login/i);
    assert.match(build, /actions\/upload-artifact@/);
    assert.match(publish, /packages: write/);
    assert.doesNotMatch(publish, /actions\/checkout|docker (build|run)\b|docker\/login-action/);
    assert.match(publish, /actions\/download-artifact@[\s\S]*sha256sum[\s\S]*docker login[\s\S]*docker push/);
    assert.match(publish, /sha256sum[\s\S]*docker image load[\s\S]*docker image inspect[\s\S]*docker login/);
    for (const [, script] of yaml.matchAll(/^        run: \|\n((?:          .*\n)+)/gm)) {
      const result = spawnSync('bash', ['-n', '-c', script], { timeout: 2000, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
  });
}

test('candidate rejects a changed archive before Docker and rechecks labels after transfer', t => {
  const root = mkdtempSync(join(tmpdir(), 'wiki-ci-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'verified'));
  const archive = join(root, 'verified/image.tar.gz');
  const called = join(root, 'called');
  const env = {
    PATH: root + ':/usr/bin:/bin', RUNNER_TEMP: root, GITHUB_ENV: join(root, 'env'),
    CHECKSUM: createHash('sha256').update('verified').digest('hex'),
    IMAGE_ID: 'sha256:' + '1'.repeat(64), PROFILE: 'olive.dark.integrated.local.api',
    DB_TYPE: 'integrated', SESSION_TYPE: 'integrated'
  };
  writeFileSync(join(root, 'docker'), `#!/bin/bash
touch "$RUNNER_TEMP/called"
case "$1 $2" in
  'image load') exit 0 ;;
  'image inspect') echo '[{"Config":{"Labels":{"io.ecosystem.build-profile":"olive.dark.integrated.local.api","net.yws.database-type":"integrated","net.yws.session-type":"integrated"}}}]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const script = workflow('release-candidate').split('- name: Verify transferred image')[1].split('run: |')[1].split('      - name:')[0];
  const check = () => spawnSync('bash', ['-c', script], { cwd: root, env, timeout: 3000 });
  writeFileSync(archive, 'tampered');
  assert.notEqual(check().status, 0);
  assert.equal(existsSync(called), false);
  writeFileSync(archive, 'verified');
  assert.equal(check().status, 0);
  assert.equal(existsSync(called), true);
  env.DB_TYPE = 'postgres';
  assert.notEqual(check().status, 0);
});

test('production release rejects modified images, Compose files and checksum lists before publication', t => {
  const yaml = workflow('publish-release');
  assert.ok(yaml.includes('artifact-ids: ${{ needs.build.outputs.artifact_id }}'));
  assert.ok(yaml.includes('artifact_id: ${{ steps.transfer.outputs.artifact-id }}'));
  assert.match(yaml, /environment: production-release/);
  const root = mkdtempSync(join(tmpdir(), 'wiki-release-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const assets = join(root, 'release-assets');
  mkdirSync(assets);
  const files = ['images.json', 'DOCKER.md', 'INSTALL.md', 'VARIANTS.md', 'full-workspace.env.example',
    'full-workspace.product.compose.yaml'];
  for (const variant of ['standalone', 'space-dependant', 'full-workspace']) {
    files.push(variant + '.compose.yaml', variant + '.json', 'yourwiki-' + variant + '.tar.gz');
  }
  for (const file of files) writeFileSync(join(assets, file), 'fixture ' + file);
  const run = (step, env) => {
    const script = yaml.split('- name: ' + step + '\n')[1].split('run: |')[1].split('      - name:')[0].split('\n  publish:')[0];
    const result = spawnSync('bash', ['-c', script], { cwd: root, env: { PATH: '/usr/bin:/bin', ...env }, timeout: 5000 });
    assert.ifError(result.error);
    return result.status;
  };
  const output = join(root, 'output');
  assert.equal(run('Checksum the complete release bundle', { GITHUB_OUTPUT: output }), 0);
  const EXPECTED_CHECKSUMS = readFileSync(output, 'utf8').trim().split('=')[1];
  const check = () => run('Verify the transferred release bundle', { EXPECTED_CHECKSUMS });
  assert.equal(check(), 0);
  for (const file of ['yourwiki-standalone.tar.gz', 'full-workspace.compose.yaml', 'images.json', 'SHA256SUMS']) {
    const path = join(assets, file);
    const original = readFileSync(path);
    writeFileSync(path, 'modified');
    assert.equal(check(), 1, file);
    writeFileSync(path, original);
  }
  writeFileSync(join(assets, 'unexpected.json'), 'extra');
  assert.equal(check(), 1);
});
