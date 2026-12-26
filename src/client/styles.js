// 客户端样式单：只使用 --dsw-alias-*（以及少量 --dsw-focus/radius/shadow）主题变量并附安全 fallback，无外部 CSS 依赖。
export const STYLE_ATTR = 'data-dsh-image-studio-style';

export const STYLE_TEXT = `
.dsh-imgstudio-panel,
.dsh-imgstudio-panel *,
.dsh-imgstudio-tool,
.dsh-imgstudio-tool * {
  box-sizing: border-box;
}

.dsh-imgstudio-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  min-width: 0;
  padding: 14px 14px 16px;
  color: var(--dsw-alias-label-primary, #e6e6e8);
  font-size: 13px;
  line-height: 1.5;
  text-align: left;
}

.dsh-imgstudio-panel-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.dsh-imgstudio-panel-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dsh-imgstudio-panel-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  color: var(--dsw-alias-label-primary, #e6e6e8);
}

.dsh-imgstudio-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-accent, var(--dsw-alias-brand-primary, #4f8cff));
  background: var(--dsw-alias-interactive-bg-selected, rgba(79, 140, 255, 0.16));
}

.dsh-imgstudio-meta-line {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, #9a9aa2);
}

.dsh-imgstudio-prompt {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary, #b8b8c0);
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.dsh-imgstudio-stage {
  position: relative;
  width: 100%;
  min-height: 120px;
  flex: none;
  overflow: hidden;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 0;
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
}

.dsh-imgstudio-stage-img {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
  user-select: none;
  -webkit-user-drag: none;
}

.dsh-imgstudio-canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  cursor: crosshair;
  touch-action: none;
  outline: none;
}

.dsh-imgstudio-canvas:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary, #4f8cff));
  outline-offset: -2px;
}

.dsh-imgstudio-hint {
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsw-alias-label-tertiary, #9a9aa2);
}

.dsh-imgstudio-keyhint {
  font-size: 11px;
  line-height: 1.5;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary, #9a9aa2));
}

.dsh-imgstudio-stage-error {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 16px;
  text-align: center;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, #b8b8c0);
}

.dsh-imgstudio-selection-summary {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary, #b8b8c0);
  padding: 6px 8px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.08));
  word-break: break-word;
}

.dsh-imgstudio-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.dsh-imgstudio-tool-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #b8b8c0);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.dsh-imgstudio-tool-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.14));
  color: var(--dsw-alias-label-primary, #e6e6e8);
}

.dsh-imgstudio-tool-btn[aria-pressed="true"] {
  color: var(--dsw-alias-label-accent, var(--dsw-alias-brand-primary, #4f8cff));
  background: var(--dsw-alias-interactive-bg-selected, rgba(79, 140, 255, 0.16));
  border-color: var(--dsw-alias-state-business-primary, rgba(79, 140, 255, 0.55));
  font-weight: 600;
}

.dsh-imgstudio-tool-btn:focus-visible,
.dsh-imgstudio-btn:focus-visible,
.dsh-imgstudio-tool-figure:focus-visible,
.dsh-imgstudio-version:focus-visible,
.dsh-imgstudio-textarea:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary, #4f8cff));
  outline-offset: 1px;
}

.dsh-imgstudio-tool-btn:disabled,
.dsh-imgstudio-btn:disabled,
.dsh-imgstudio-version:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.dsh-imgstudio-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dsh-imgstudio-textarea {
  display: block;
  width: 100%;
  min-height: 78px;
  padding: 8px 10px;
  resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-base, rgba(0, 0, 0, 0.12));
  color: var(--dsw-alias-label-primary, #e6e6e8);
  font: inherit;
  font-size: 13px;
  line-height: 1.55;
}

.dsh-imgstudio-textarea::placeholder {
  color: var(--dsw-alias-label-tertiary, #9a9aa2);
}

.dsh-imgstudio-textarea:disabled {
  opacity: 0.6;
}

.dsh-imgstudio-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.dsh-imgstudio-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12));
  color: var(--dsw-alias-label-primary, #e6e6e8);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, opacity 0.15s ease, border-color 0.15s ease;
}

.dsh-imgstudio-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active, rgba(127, 127, 127, 0.2));
}

.dsh-imgstudio-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #3b82f6));
  color: var(--dsw-alias-label-primary-foreground, #ffffff);
  font-weight: 600;
}

.dsh-imgstudio-btn--primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #3b82f6));
  filter: brightness(1.08);
}

.dsh-imgstudio-btn--small {
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  line-height: 18px;
}

.dsh-imgstudio-status {
  padding: 18px 4px;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, #b8b8c0);
}

.dsh-imgstudio-error-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
}

.dsh-imgstudio-notice {
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
  color: var(--dsw-alias-label-secondary, #b8b8c0);
  font-size: 12px;
  line-height: 1.55;
  word-break: break-word;
}

.dsh-imgstudio-notice--error {
  border-color: var(--dsw-alias-state-error-primary, #ef4444);
  background: var(--dsw-alias-state-error-secondary, rgba(239, 68, 68, 0.12));
  color: var(--dsw-alias-state-error-label, var(--dsw-alias-label-primary, #e6e6e8));
}

.dsh-imgstudio-notice--success {
  border-color: var(--dsw-alias-state-success-primary, #22c55e);
  background: var(--dsw-alias-state-success-secondary, rgba(34, 197, 94, 0.12));
  color: var(--dsw-alias-label-primary, #e6e6e8);
}

.dsh-imgstudio-progress {
  position: relative;
  width: 100%;
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--dsw-alias-bg-mask-1, rgba(127, 127, 127, 0.2));
}

.dsh-imgstudio-progress-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 34%;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #4f8cff));
  animation: dsh-imgstudio-indeterminate 1.35s ease-in-out infinite;
}

@keyframes dsh-imgstudio-indeterminate {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(330%); }
}

@media (prefers-reduced-motion: reduce) {
  .dsh-imgstudio-progress-bar {
    animation: none;
    width: 100%;
    opacity: 0.55;
  }
}

.dsh-imgstudio-wait {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
  color: var(--dsw-alias-label-secondary, #b8b8c0);
  font-size: 12px;
  line-height: 1.55;
}

.dsh-imgstudio-wait--busy {
  border-color: var(--dsw-alias-state-business-primary, rgba(79, 140, 255, 0.55));
}

.dsh-imgstudio-wait--success {
  border-color: var(--dsw-alias-state-success-primary, #22c55e);
  background: var(--dsw-alias-state-success-secondary, rgba(34, 197, 94, 0.12));
  color: var(--dsw-alias-label-primary, #e6e6e8);
}

.dsh-imgstudio-wait--error {
  border-color: var(--dsw-alias-state-error-primary, #ef4444);
  background: var(--dsw-alias-state-error-secondary, rgba(239, 68, 68, 0.12));
  color: var(--dsw-alias-state-error-label, var(--dsw-alias-label-primary, #e6e6e8));
}

.dsh-imgstudio-wait-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dsh-imgstudio-wait-text {
  flex: 1 1 160px;
  min-width: 0;
  word-break: break-word;
}

.dsh-imgstudio-versions-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.dsh-imgstudio-section-label {
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, #b8b8c0);
}

.dsh-imgstudio-versions {
  display: flex;
  gap: 8px;
  padding: 2px 2px 6px;
  overflow-x: auto;
  overflow-y: hidden;
  min-width: 0;
}

.dsh-imgstudio-version {
  position: relative;
  flex: none;
  width: 58px;
  height: 58px;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.dsh-imgstudio-version:hover:not(:disabled) {
  border-color: var(--dsw-alias-state-business-primary, #4f8cff);
}

.dsh-imgstudio-version[aria-pressed="true"] {
  border-color: var(--dsw-alias-state-business-primary, #4f8cff);
  box-shadow: 0 0 0 2px var(--dsw-alias-state-business-primary, #4f8cff);
}

.dsh-imgstudio-version img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.dsh-imgstudio-version-tag {
  position: absolute;
  right: 0;
  bottom: 0;
  padding: 0 4px;
  border-top-left-radius: 6px;
  background: rgba(0, 0, 0, 0.66);
  color: #ffffff;
  font-size: 10px;
  line-height: 15px;
  font-weight: 600;
}

.dsh-imgstudio-tab-title {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-imgstudio-tool {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: 100%;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.08)));
  color: var(--dsw-alias-label-primary, #e6e6e8);
  font-size: 13px;
  line-height: 1.5;
  text-align: left;
}

.dsh-imgstudio-tool--error {
  border-color: var(--dsw-alias-state-error-primary, #ef4444);
}

.dsh-imgstudio-tool-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.dsh-imgstudio-tool-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary, #e6e6e8);
}

.dsh-imgstudio-tool--error .dsh-imgstudio-tool-title {
  color: var(--dsw-alias-state-error-label, var(--dsw-alias-label-primary, #e6e6e8));
}

.dsh-imgstudio-tool-meta {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, #9a9aa2);
}

.dsh-imgstudio-tool-prompt {
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary, #b8b8c0);
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.dsh-imgstudio-tool-error-text {
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsw-alias-state-error-label, var(--dsw-alias-label-primary, #e6e6e8));
  word-break: break-word;
  white-space: pre-wrap;
}

.dsh-imgstudio-tool-figure {
  display: block;
  align-self: flex-start;
  max-width: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
  cursor: zoom-in;
  transition: border-color 0.15s ease;
}

.dsh-imgstudio-tool-figure:hover {
  border-color: var(--dsw-alias-state-business-primary, #4f8cff);
}

.dsh-imgstudio-tool-img {
  display: block;
  max-width: 100%;
  height: auto;
  max-height: 460px;
  object-fit: contain;
}

.dsh-imgstudio-tool-hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary, #9a9aa2);
}

.dsh-imgstudio-fence {
  display: block;
  align-self: flex-start;
  max-width: 100%;
  margin: 8px 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
  cursor: zoom-in;
  text-align: left;
  transition: border-color 0.15s ease;
}

.dsh-imgstudio-fence:hover {
  border-color: var(--dsw-alias-state-business-primary, #4f8cff);
}

.dsh-imgstudio-fence:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, #4f8cff);
  outline-offset: 2px;
}

.dsh-imgstudio-fence-img {
  display: block;
  max-width: 100%;
  height: auto;
  max-height: 460px;
  object-fit: contain;
}
`;
