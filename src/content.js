function normalizeTweetUrl(inputUrl) {
  const url = new URL(inputUrl);
  const match = url.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
  if (!match) throw new Error('请先打开一条 X/Twitter 贴文详情页');
  const [, username, statusId] = match;
  return `https://x.com/${username}/status/${statusId}`;
}

function textWithLineBreaks(element) {
  const clone = element.cloneNode(true);
  clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return clone.textContent
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function imageFileName(url, index) {
  const parsed = new URL(url);
  const format = parsed.searchParams.get('format') || 'jpg';
  return `x-image-${Date.now()}-${index + 1}.${format.replace(/[^a-z0-9]/gi, '')}`;
}

function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('图片读取失败'));
    reader.readAsDataURL(blob);
  });
}

async function compressImageBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  const maxSide = 900;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.72));
}

async function fetchImageFile(url, index) {
  const response = await fetch(url, {
    credentials: 'include',
    cache: 'force-cache',
    headers: { Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8' }
  });
  if (!response.ok) throw new Error(`浏览器读取图片失败：HTTP ${response.status}`);
  const originalBlob = await response.blob();
  const blob = originalBlob.type.startsWith('image/')
    ? await compressImageBlob(originalBlob)
    : originalBlob;
  const dataUrl = await blobToDataUrl(blob || originalBlob);
  return {
    sourceUrl: url,
    name: imageFileName(url, index).replace(/\.[^.]+$/, '.jpg'),
    contentType: 'image/jpeg',
    dataBase64: dataUrl.split(',')[1] || arrayBufferToBase64(await (blob || originalBlob).arrayBuffer())
  };
}

function extractPromptText(fullText) {
  const text = (fullText || '').trim();
  const marker = /(?:^|\n)\s*Prompt\s*[↘↓➡️\-:：]*\s*\n?/i;
  const match = text.match(marker);
  if (!match) return text;
  return text.slice((match.index || 0) + match[0].length).trim();
}

async function extractTweetFromDocument(document) {
  const source = normalizeTweetUrl(document.location.href);
  const article = document.querySelector('article[data-testid="tweet"]') || document.querySelector('article');
  if (!article) throw new Error('未找到贴文内容，请确认页面已加载完成');

  const textElement = article.querySelector('[data-testid="tweetText"]');
  const fullText = textElement ? textWithLineBreaks(textElement) : '';
  const prompt = extractPromptText(fullText);
  const imageUrls = unique(
    [...article.querySelectorAll('[data-testid="tweetPhoto"] img, img[src*="pbs.twimg.com/media"]')]
      .map((img) => img.currentSrc || img.src)
      .filter((src) => src && src.includes('pbs.twimg.com/media'))
  );

  if (!prompt && imageUrls.length === 0) {
    throw new Error('未提取到贴文文字或图片，请确认当前是公开贴文详情页');
  }
  return { prompt, imageUrls, source };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'EXTRACT_X_TWEET') {
    extractTweetFromDocument(document)
      .then((tweet) => sendResponse({ ok: true, tweet }))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }
  if (message?.type === 'FETCH_X_IMAGE') {
    fetchImageFile(message.url, message.index || 0)
      .then((file) => sendResponse({ ok: true, file }))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }
  return true;
});
