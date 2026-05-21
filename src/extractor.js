export function normalizeTweetUrl(inputUrl) {
  const url = new URL(inputUrl);
  const match = url.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
  if (!match) {
    throw new Error('请先打开一条 X/Twitter 贴文详情页');
  }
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

export function extractPromptText(fullText) {
  const text = (fullText || '').trim();
  const marker = /(?:^|\n)\s*Prompt\s*[↘↓➡️\-:：]*\s*\n?/i;
  const match = text.match(marker);
  if (!match) return text;
  return text.slice((match.index || 0) + match[0].length).trim();
}

export function extractTweetFromDocument(document) {
  const source = normalizeTweetUrl(document.location.href);
  const article = document.querySelector('article[data-testid="tweet"]') || document.querySelector('article');
  if (!article) {
    throw new Error('未找到贴文内容，请确认页面已加载完成');
  }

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
