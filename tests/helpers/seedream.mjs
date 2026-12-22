import { createApplication } from '../../server/index.mjs';
import { fixture } from './transparency.mjs';

export const groupId = 73;
export const standard = { id: 2, name: '普通生图', platform: 'openai', allow_image_generation: true };
export const dedicated = { ...standard, id: groupId, name: '无限生图' };

export async function seedreamFixture(t, { groups = () => [standard, dedicated], upstreamResponse } = {}) {
  const keys = new Map();
  const f = await fixture(t, false, options => {
    Object.assign(options.gateway, {
      groups,
      async createKey(token, id) {
        const key = { id, user_id: 1, group_id: id, group_ids: [id], key: 'fixture-image-group-' + id, status: 'active', expires_at: null };
        keys.set(id, key);
        return key;
      },
      async getKey(token, id) { return keys.get(id); }
    });
    return createApplication({ ...options, seedreamGroupId: groupId });
  }, upstreamResponse);
  const body = patch => f.body({ groupId, prompt: '一把蓝色椅子', background: 'auto', imageModel: 'seedream-5.5', ...patch });
  return { ...f, body, keys };
}
