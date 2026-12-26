import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ARTIFACT_FENCE_LANGUAGE,
  artifactFenceBlock,
  ArtifactError,
  ARTIFACT_ERROR_CODES as C,
} from '../src/shared/manifest.js';

const ID = 'art_12345678-1234-4234-8234-123456789abc';

test('ARTIFACT_FENCE_LANGUAGE 是聊天围栏语言 image-studio-artifact', () => {
  assert.equal(ARTIFACT_FENCE_LANGUAGE, 'image-studio-artifact');
});

test('artifactFenceBlock 为合法作品 ID 生成围栏块，正文只含 ID', () => {
  const block = artifactFenceBlock(ID);
  assert.equal(block, '```image-studio-artifact\n' + ID + '\n```');
  assert.equal(block.split('\n').length, 3);
  assert.equal(block.split('\n')[0], '```image-studio-artifact');
  assert.equal(block.split('\n')[1], ID);
  assert.equal(block.split('\n')[2], '```');
});

test('artifactFenceBlock 拒绝空值、非字符串与会破坏围栏的内容', () => {
  for (const bad of [undefined, null, '', 'art 1', 'art\n1', ID + '\n```', 123]) {
    assert.throws(() => artifactFenceBlock(bad), (error) => {
      assert.ok(error instanceof ArtifactError);
      assert.equal(error.code, C.INVALID_INPUT);
      return true;
    });
  }
  // 单元测试里的短 ID 也可原样形成围栏块（生产路径的作品 ID 在创建时已经过严格校验）。
  assert.equal(artifactFenceBlock('art_1'), '```image-studio-artifact\nart_1\n```');
});
