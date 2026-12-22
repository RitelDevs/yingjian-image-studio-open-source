export const DEFAULT_IMAGE_MODEL = 'gpt-image-2.6-flare';
export const SEEDREAM_MODEL = 'seedream-5.5';
export const SEEDREAM_OPTION = Object.freeze({ id: SEEDREAM_MODEL, label: 'Seedream 5.5' });
export const SEEDREAM_SIZES = Object.freeze(['1K', '2K']);
export const isSeedreamGroup = group => group?.imageModels?.some(item => item.id === SEEDREAM_MODEL) === true;

export const IMAGE_MODEL_OPTIONS = Object.freeze([
  Object.freeze({ id: DEFAULT_IMAGE_MODEL, label: 'GPT 2.6 Flare' }),
  Object.freeze({ id: 'gpt-image-2.6-sunburst', label: 'GPT 2.6 Sunburst' })
]);

const retired = new Set(['gpt-image-2.5', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']);
export const isRetiredImageModel = id => retired.has(id);
// Only translate defaults and editable drafts. A submitted request keeps its original identity.
export const normalizeImageModelId = id => isRetiredImageModel(id) ? DEFAULT_IMAGE_MODEL : id;
export const imageModelLabel = id => id === SEEDREAM_MODEL ? SEEDREAM_OPTION.label
  : isRetiredImageModel(id) || id == null
  ? 'Images 2.5（旧方案）'
  : IMAGE_MODEL_OPTIONS.find(item => item.id === id)?.label || id;
