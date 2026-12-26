// 聊天围栏 HOC：把工具返回的 ```image-studio-artifact 围栏渲染为可直接显示、可点击打开右侧面板的图片。
// 历史原因：DSH 的 MarkdownImage 会把 /api/... 普通图片地址当作工作区文件路径经 /api/file 读取，
// 导致「图片无法预览」；走官方 conversation.chat.markdown.fence 扩展点由插件组件直接加载作品图路由。
import * as React from 'react';
import { ARTIFACT_FENCE_LANGUAGE, artifactImageUrl, isValidArtifactId } from '../shared/manifest.js';
import { openArtifactPanel } from './pure.js';

export function createImageStudioFence(ctx, t) {
  function ImageStudioFence(props) {
    const { code, streaming, children, sessionId } = props || {};
    // 流式输出时围栏尚未闭合，回退到宿主默认代码块，等围栏完成后再渲染图片。
    if (streaming) return children === undefined ? null : children;
    const artifactId = typeof code === 'string' ? code.trim() : '';
    if (!isValidArtifactId(artifactId)) return children === undefined ? null : children;
    const open = () => {
      openArtifactPanel(ctx, artifactId, sessionId);
    };
    return React.createElement(
      'button',
      {
        type: 'button',
        className: 'dsh-imgstudio-fence',
        'data-image-studio-fence': artifactId,
        'data-fence-language': ARTIFACT_FENCE_LANGUAGE,
        title: t('toolOpenHint'),
        'aria-label': t('toolOpenHint'),
        onClick: open,
      },
      React.createElement('img', {
        className: 'dsh-imgstudio-fence-img',
        src: artifactImageUrl(artifactId),
        alt: t('fenceImageAlt'),
        draggable: false,
        decoding: 'async',
        loading: 'lazy',
      }),
    );
  }
  return ImageStudioFence;
}
