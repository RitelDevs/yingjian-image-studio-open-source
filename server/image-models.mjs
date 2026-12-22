import { GatewayError } from './gateway.mjs';
import { SEEDREAM_MODEL, SEEDREAM_OPTION, IMAGE_MODEL_OPTIONS, imageModelLabel, isRetiredImageModel, normalizeImageModelId } from '../shared/image-models.mjs';

export function createImageModelSelection(defaultModel, configured, dedicatedGroup = '') {
  const groupId = dedicatedGroup === '' ? null : Number(dedicatedGroup);
  if (groupId !== null && (!/^[1-9][0-9]*$/.test(String(dedicatedGroup)) || !Number.isSafeInteger(groupId))) {
    throw new Error('SEEDREAM_GROUP_ID must be a positive integer.');
  }
  const isDedicated = id => groupId !== null && groupId === id;
  const ids = configured ?? [defaultModel, ...IMAGE_MODEL_OPTIONS.map(item => item.id)];
  if (!Array.isArray(ids) || !ids.length || [defaultModel, ...ids].some(id => typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(id))) throw new Error('IMAGE_MODELS must contain valid model IDs.');
  if ([defaultModel, ...ids].some(id => /^seedream/i.test(id))) {
    throw new Error('Configure Seedream using SEEDREAM_GROUP_ID, not the global image model list.');
  }
  const normalizedDefault = normalizeImageModelId(defaultModel);
  const allowed = [...new Set([normalizedDefault, ...ids.filter(id => !isRetiredImageModel(id))])];
  return {
    defaultModel: normalizedDefault,
    models: allowed.map(id => ({ id, label: imageModelLabel(id) })),
    isDedicated,
    describeGroup(group) {
      return isDedicated(group.id) ? { ...group, imageModels: [SEEDREAM_OPTION] } : group;
    },
    select(value, selectedGroup, direct = false) {
      if (isDedicated(selectedGroup)) {
        if (!direct || value !== SEEDREAM_MODEL) {
          throw new GatewayError('此分组仅支持 Seedream 5.5 直出文生图，请切换分组或模型。', 400, false, 'seedream_group_only');
        }
        return value;
      }
      if (value === undefined) return normalizedDefault;
      if (isRetiredImageModel(value)) throw new GatewayError('Images 2.5 已下线，请刷新页面后重新选择生图模型。', 400, false, 'image_model_retired');
      if (typeof value !== 'string' || !allowed.includes(value)) throw new GatewayError('所选生图模型不可用，请重新选择并整理方案。', 400, false, 'image_model_invalid');
      return value;
    },
    stored(value, selectedGroup) {
      // Plans predating model selection were locked to Images 2.5.
      if (value == null || isRetiredImageModel(value)) throw new GatewayError('Images 2.5 已下线，请选择新模型后重新整理方案。', 409, false, 'image_model_retired');
      return this.select(value, selectedGroup);
    }
  };
}
