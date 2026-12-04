import OpenAI from 'openai';

export const openai = new OpenAI({ apiKey: '{{S:openai:main}}' });

export async function askClaude(prompt: string) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': '{{S:anthropic:main}}',
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: 'claude-model', max_tokens: 512, messages: [{ role: 'user', content: prompt }] }),
  });
  return res.json();
}

export const geminiKey = '{{S:google:maps}}';
