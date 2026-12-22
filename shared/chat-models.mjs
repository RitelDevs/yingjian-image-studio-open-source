export const DEFAULT_CHAT_MODEL = 'gpt-6.3-astra';
const labels = new Map([
  ['gpt-6-luna', 'GPT 6 Luna'],
  ['gpt-6.1-terra', 'GPT 6.1 Terra'],
  ['gpt-6.2-sol', 'GPT 6.2 Sol'],
  [DEFAULT_CHAT_MODEL, 'GPT 6.3 Astra']
]);

export const CHAT_MODELS = Object.freeze([...labels.keys()]);
export const chatModelLabel = id => labels.get(id) ?? id;
