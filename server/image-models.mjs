import { GatewayError } from './gateway.mjs';
import { IMAGE_MODEL_OPTIONS, imageModelLabel, isRetiredImageModel, normalizeImageModelId } from '../shared/image-models.mjs';

export function createImageModelSelection(defaultModel, configured) {
  const ids = configured ?? [defaultModel, ...IMAGE_MODEL_OPTIONS.map(item => item.id)];
  if (!Array.isArray(ids) || !ids.length || [defaultModel, ...ids].some(id => typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(id))) throw new Error('IMAGE_MODELS must contain valid model IDs.');
  const normalizedDefault = normalizeImageModelId(defaultModel);
  const allowed = [...new Set([normalizedDefault, ...ids.filter(id => !isRetiredImageModel(id))])];
  return { defaultModel: normalizedDefault, models: allowed.map(id => ({ id, label: imageModelLabel(id) })), select(value) {
    if (value === undefined) return normalizedDefault;
    if (isRetiredImageModel(value)) throw new GatewayError('Images 2.5 已下线，请刷新页面后重新选择生图模型。', 400, false, 'image_model_retired');
    if (typeof value !== 'string' || !allowed.includes(value)) throw new GatewayError('所选生图模型不可用，请重新选择并整理方案。', 400, false, 'image_model_invalid');
    return value;
  }, stored(value) {
    // Plans predating model selection were locked to Images 2.5.
    if (value == null || isRetiredImageModel(value)) throw new GatewayError('Images 2.5 已下线，请选择新模型后重新整理方案。', 409, false, 'image_model_retired');
    return this.select(value);
  } };
}
