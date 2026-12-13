// Calls the Next.js route handler the way the framework does: with a standard `Request`.
import { POST } from './app/api/searches/route.ts';

const response = await POST(
  new Request('https://example.com/api/searches', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'nextjs-example-request-1' },
    body: JSON.stringify({ terms: ['When to plant out broad beans?'] }),
  }),
);
console.log(
  `${response.status} ${response.headers.get('Idempotency-Key')} ${await response.text()}`,
);
