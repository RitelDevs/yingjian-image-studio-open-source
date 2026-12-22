export const DEFAULT_IMAGE_MODEL = 'gpt-image-2.5';
export const IMAGE_MODEL_OPTIONS = Object.freeze([
  Object.freeze({ id: DEFAULT_IMAGE_MODEL, label: 'Images 2.5' }),
  Object.freeze({ id: 'gpt-image-2.6-flare', label: 'Flare 2.6 · 快速' }),
  Object.freeze({ id: 'gpt-image-2.6-sunburst', label: 'Sunburst 2.6 · 强力' })
]);
export const normalizeImageModelId = id => id === 'gpt-image-2.5-flare' || id === 'gpt-image-2.5-sunburst' ? DEFAULT_IMAGE_MODEL : id;
export const imageModelLabel = id => IMAGE_MODEL_OPTIONS.find(item => item.id === normalizeImageModelId(id))?.label || id || 'Images 2.5（旧方案）';
