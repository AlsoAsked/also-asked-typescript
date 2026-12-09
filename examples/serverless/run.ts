// Calls the Next.js route handler the way the framework does: with a standard `Request`.
import { POST } from './nextjs/app/api/searches/route.ts';

const response = await POST(
  new Request('https://example.com/api/searches', {
    method: 'POST',
    body: JSON.stringify({ terms: ['When to plant out broad beans?'] }),
  }),
);
console.log(`${response.status} ${await response.text()}`);
