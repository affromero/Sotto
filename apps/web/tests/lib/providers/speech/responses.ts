export const wave = Buffer.from(
  '524946462800000057415645666d74201000000001000100c05d000080bb000002001000646174610400000001000200',
  'hex'
);

export function geminiOutput(...content: unknown[]) {
  return Response.json({
    status: 'completed',
    steps: [
      { type: 'user_input', content: [{ type: 'text', text: 'input' }] },
      { type: 'model_output', content },
    ],
  });
}

export const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]);
function event(output: object) {
  return `event:result\r\ndata:${JSON.stringify({ output: { finish_reason: 'null', ...output } })}\r\n\r\n`;
}

export const qwenSentence = [
  event({ type: 'sentence-begin' }),
  ...[mp3.subarray(0, 4), mp3.subarray(4)].map((bytes) =>
    event({ type: 'sentence-synthesis', audio: { data: bytes.toString('base64') } })
  ),
  event({ type: 'sentence-end' }),
].join('');

export const qwenStop = event({
  finish_reason: 'stop',
  audio: { data: '', url: 'https://example.invalid/unused.mp3' },
});
