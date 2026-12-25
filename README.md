# ModelRoute

One OpenAI-compatible endpoint for free AI models. ModelRoute picks a model for each prompt, checks the answer where it can be checked, and hands you a receipt that says why. It costs nothing: a model that is not on the free list is refused before a request is sent.

```
Routing receipt                         b537f885
------------------------------------------------
GPT-OSS 120B
It passed 46 of 50 of your code checks.

1  gemini-3.8-flash               Failed its check
2  openai/gpt-oss-120b            Answered

✓  Passes your tests: 3 assertions passed.
------------------------------------------------
Time                                       2.9 s
Total                                      $0.00
```

(An example. Your numbers come from your own requests.)

## Start

You need Node 22.13 or newer.

```bash
git clone https://github.com/cax6505/ModelRoute.git
cd ModelRoute
npm install
npm run local
```

The dashboard opens at `http://localhost:3000/dashboard`. There is no account, password or database to set up. One model works without any key, with short answers and two requests a minute. Add free keys on the **Models** page for the rest.

## Use it from your code

Any OpenAI client works:

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:3000/v1", api_key="local")

answer = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "What is DNS?"}],
)
```

| `model` | What it does |
| --- | --- |
| `auto` | Best answer, based on evidence |
| `auto:fast` | Lowest response time |
| `auto:cheap` | Spends the most plentiful free allowance first |
| `groq/openai/gpt-oss-120b` | One model you name. `GET /v1/models` lists them |

Streaming, tool calls and `response_format` work. On your own computer any API key is accepted. On a server, create one on the **API keys** page.

### Ask for a checked answer

Add `verify` to a request:

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Write a JavaScript function add(a, b)."}],
    "verify": { "mode": "strict", "tests": "assert(add(2, 3) === 5)" }
  }'
```

| Field | Meaning |
| --- | --- |
| `mode` | `auto` checks what it can. `strict` also holds a stream back until it passes. `off` skips checks |
| `tests` | JavaScript assertions, run against the answer in a sandbox with no network or files |
| `json`, `jsonSchema` | The answer must be JSON, or match a schema. `response_format` sets these for you |
| `contains` | Text the answer must include |

If a check fails, the next model is tried. If nothing can be checked, the result is `unchecked`, never a guess. The receipt comes back in the `modelroute` field.

## How it chooses

1. **Sort.** Rules decide what kind of task the prompt is, such as code, extraction or reasoning.
2. **Rank.** Models are ordered by how often they have passed that kind of task for you. A model with no record starts from an estimate based on its size, and evidence soon outweighs it.
3. **Budget.** A quota ledger tracks what is left of each free allowance, using published limits and the ones providers reveal in their replies. Models that are out are skipped.
4. **Check and retry.** Failed checks, outages and rate limits move on to the next model.

If you prefer to decide yourself, set a fixed order on the **Routing policy** page.

### Night Shift

Free limits reset every day whether you use them or not. Night Shift spends what is left, shortly before the reset, re-running a sample of your own prompts on other models and scoring the answers. A fifth of each allowance is always kept for you.

It is **off by default**. When it is on, prompts are saved in your own database and sent to the other providers you have connected. Prompts that look like they contain a password or API key are left out. This catches common formats, not every secret, and personal details are not detected, so leave it off for private work. Switching it off also stops a run in progress.

## Free models

Checked on 25 December 2026.

| Provider | Models | Free limit | Key |
| --- | --- | --- | --- |
| OVHcloud | Qwen 3.8 27B | 2 requests a minute, 500-token answers | None |
| [Groq](https://console.groq.com/keys) | GPT-OSS 120B, GPT-OSS 20B, Qwen 3.8 27B | 100 requests a day per model | Free |
| [Google Gemini](https://aistudio.google.com/apikey) | Gemini 3.8 Flash, 4 Hydrogen, 3.6 Flash, Helium, 3.5 Flash-Lite, 3.1 Flash-Lite, Gemma 4 31B | Shown in AI Studio, learned as you go | Free |
| [OpenRouter](https://openrouter.ai/settings/keys) | Nemotron 3 Ultra, GLM 5.3, Gemma 4 31B, and any new `:free` model | 50 requests a day in total | Free |
| [Cloudflare Workers AI](https://dash.cloudflare.com/profile/api-tokens) | GPT-OSS 120B, GPT-OSS 20B, GLM 4.7 Flash, Gemma 4 26B | 10,000 Neurons a day | Free |
| [NVIDIA API Catalog](https://build.nvidia.com/settings/api-keys) | Kimi K3.1 Pro, Nemotron 3 Ultra, GLM 5.3 Flash, Qwen 4 35B | Not published. For prototyping only | Free |

Some of these stay free only while your account does: keep billing off for the Gemini project, and stay on the free plan at Groq and Cloudflare. ModelRoute cannot see your billing settings. Google uses free-tier prompts to improve its products.

## Observatory

Providers change free models without notice. The [observatory](src/lib/observatory) gives them all the same ten prompts and publishes the results at `/observatory`. A GitHub Actions job runs it daily. To turn that on, add your provider keys as repository secrets. It uses about ten requests per model, so separate keys are a good idea.

```bash
npm run observatory -- --providers=groq --dry-run
```

## Host it

A hosted copy has no sign-in, and anyone with the address can open it. Visitors can try the playground (10 requests a minute and 50 a day each, 30 a minute in total), and see the models, analytics and what has been learned. They cannot change settings, create API keys or see requests, and nothing is learned or saved from their prompts. Their requests do use your free limits.

You manage it from your own computer: put the same `DATABASE_URL` in `.env.local` and run `npm run dev`. API keys you create there work on the hosted copy too.

**Your own server.** `npm run build`, then run `.next/standalone/server.js` with `.next/static` and `public` copied next to it. (The `dist/` folder is only for the `modelroute` command and does not run on its own.)

**Vercel.** Import the repository and set:

| Variable | Why |
| --- | --- |
| `DATABASE_URL` | A Postgres connection string. Neon and Supabase have free plans. Without it, data is lost between runs |
| `CRON_SECRET` | Lets Vercel's scheduler start Night Shift |
| Provider keys | The Models page cannot save keys on Vercel |

Tables are created on first start. [.env.example](.env.example) lists every setting.

### Upgrading from the first version

Supabase is now used as plain Postgres: set `DATABASE_URL` to its connection string in place of the URL, anon and service-role keys. Existing API keys and request logs are imported once. Upstash is no longer needed.

## Develop

```bash
npm run dev        # http://127.0.0.1:3000
npm test
npm run lint
npm run package    # production build in dist/
```

`dev`, `test` and `build` first check the installed packages and repair them if needed. On a Mac, keep the project outside Desktop and Documents if iCloud syncs them: when the disk is nearly full, macOS moves files there off the disk and everything that reads them stalls. The generated folders are marked so iCloud skips them, but your source files and `.git` are not.

| Folder | What is in it |
| --- | --- |
| `src/lib/core` | Routing, quota, evidence, checks and Night Shift. No Next.js imports |
| `src/lib/providers` | The free-model catalog and one client for every provider |
| `src/lib/store` | SQLite and Postgres behind one interface |
| `src/lib/observatory` | The fixed test set and its scoring |
| `src/app` | API routes, dashboard and public pages |

To add a model, edit [catalog.ts](src/lib/providers/catalog.ts) and link the provider's own page that says it is free. The interface follows [docs/DESIGN.md](docs/DESIGN.md).

## Limits worth knowing

- Free tiers can change or disappear at any time.
- Checks cover JavaScript tests, code that compiles, JSON and required text. They cannot tell whether an essay is good. Your ratings and Night Shift fill that gap, less precisely.
- Code tests run JavaScript only.
- ModelRoute is made for one person or a small team, not for reselling free tiers.

## License

[MIT](LICENSE)
