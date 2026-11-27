Fix storium issue #8. The issue, as filed:

# connect(): the password-fn branch throws for URLs that cannot work on any branch

## What

On the `password`-as-a-function branch, `connect()` throws for URLs that cannot work on *any* branch, while the plain string branch accepts the same URLs and lets `pg` fail at dial time. The two branches disagree about failures that are not branch-specific.

Measured on published `storium@0.15.5`, `pg@8.22.0`, Node 24.9.0.

## Repro

```js
import { storium } from 'storium';

const fn = async () => 'token';

// (1) unparsable URL
storium.connect({ dialect: 'postgresql', url: 'not-a-url', password: fn });
// => TypeError: Invalid URL
storium.connect({ dialect: 'postgresql', url: 'not-a-url' });
// => OK. pool.options.connectionString === 'not-a-url', pg fails at dial

// (2) URL naming no database
storium.connect({ dialect: 'postgresql', url: 'postgres://u@db.example', password: fn });
// => ConfigError: Either `url` or `host` + `database` must be provided in connection config
storium.connect({ dialect: 'postgresql', url: 'postgres://u@db.example' });
// => OK, pg fails at dial
```

## Two classes of refusal, only one of which wants to be loud

The other two `ConfigError`s on this branch are, I think, exactly right and should not change:

```js
storium.connect({ dialect: 'postgresql', url: 'postgres://u:secret@db.example/db', password: fn });
// => ConfigError: `password` is a function but `url` already carries a password: one source only

storium.connect({ dialect: 'postgresql', url: 'postgres://u@db.example/db?sslmode=require', password: fn });
// => ConfigError: ... the URL's query parameters (sslmode) would be dropped. Move them into `driverOptions` ...
```

Those two are cases where accepting the config would produce a *silently wrong* connection: the DSN would win over the function, or a `sslmode` param would quietly discard a `driverOptions.ssl` trust anchor. Failing loudly at construction is the whole value there, and the messages already name the fix.

Cases (1) and (2) are different: there is nothing in the URL that *could* be merged over the function, and no branch can make the config work. The strictness costs a throw and buys nothing the driver would not report at dial anyway.

## Proposal

On the function branch, when the URL yields nothing that could be merged over the function, build the pool from what is there and let `pg` fail at dial, the way the string branch already does. `connect()` then throws only for configs that would *misbehave*, never for configs that simply cannot work.

Independently of that: `TypeError: Invalid URL` escapes as the platform's error rather than storium's, so a caller cannot catch `ConfigError` and be done. Worth wrapping into a `ConfigError` that names the offending key either way.

## Why it matters to a caller

The IAM-token use case this branch exists for (RDS IAM, Cloud SQL IAM, Vault) tends to live in a service's boot path, where an exception is a process that will not start rather than a degraded one. A caller that must not throw at boot has to wrap `connect()` in a `try`/`catch` and pick a fallback pool. The honest fallback is awkward: dropping the password function to survive means the pool no longer has the credential it was supposed to use, and a hostless DSN can then fall through to a local default connection.

With the deferral, the pool keeps the token function and the failure surfaces as the caller's own callback error, which is the actual cause. Nothing in storium has to know anything about the caller's mode.

Happy to send a PR if the split above looks right to you.


## What to do

Make the change the issue's Proposal describes, in `src/connect.ts`, with unit tests beside the
existing ones in `src/__tests__/connect.test.ts`. Keep the two `ConfigError`s the issue says are
right exactly as they are. Update the docs that describe function passwords and add a
`CHANGELOG.md` entry under a new unreleased heading; do not change the version in `package.json`.
Follow `AGENTS.md`. Do not commit.
