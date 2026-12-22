// Share validation between the file picker, file drops and pasted images.
export const REFERENCE_LIMIT = 4;
export const REFERENCE_BYTES = 8 * 1024 * 1024;
export const REFERENCE_TOTAL_BYTES = 24 * 1024 * 1024;
export const REFERENCE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

function referenceFileType(file) {
  const type = file.type.toLowerCase();
  if (type && type !== 'application/octet-stream') return type;
  const extension = file.name.split('.').at(-1).toLowerCase();
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' })[extension] || type;
}

export function pasteReferenceImages(event, addFiles) {
  const clipboard = event.clipboardData;
  if (!clipboard || event.defaultPrevented) return;
  const files = clipboard.files.length ? [...clipboard.files] : [...clipboard.items]
    .filter(item => item.kind === 'file')
    .map(item => item.getAsFile())
    .filter(Boolean);
  const images = files.filter(file => referenceFileType(file).startsWith('image/'));
  if (!images.length) return;
  // Leave native insertion available when a clipboard item also contains plain text.
  if (!clipboard.getData('text/plain')) event.preventDefault();
  addFiles(images);
}

export function selectReferenceFiles(files, references, directoryCount = 0) {
  const accepted = [], reasons = new Set();
  let total = references.reduce((bytes, item) => bytes + (item.file?.size || 0), 0);
  if (directoryCount) reasons.add('文件夹请打开后选择其中的图片');
  for (const source of files) {
    const type = referenceFileType(source);
    if (!REFERENCE_TYPES.includes(type)) { reasons.add('仅支持 PNG、JPEG、WebP 图片'); continue; }
    if (!source.size) { reasons.add('空文件无法添加，请选择有效图片'); continue; }
    if (source.size > REFERENCE_BYTES) { reasons.add('单张图片不能超过 8 MB'); continue; }
    if (references.length + accepted.length >= REFERENCE_LIMIT) { reasons.add('参考图最多 4 张，请移除部分图片后再添加'); continue; }
    if (total + source.size > REFERENCE_TOTAL_BYTES) { reasons.add('参考图总量不能超过 24 MB'); continue; }
    accepted.push(type === source.type ? source : new File([source], source.name, { type, lastModified: source.lastModified }));
    total += source.size;
  }
  const notice = reasons.size ? `${accepted.length ? `已添加 ${accepted.length} 张，其余未添加：` : ''}${[...reasons].join('；')}。` : '';
  return { accepted, notice };
}
