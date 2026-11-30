# Tests

`domain.test.ts` is a dependency-light Node test suite executed through the installed TypeScript runner:

```sh
npm exec -- tsx --test tests/domain.test.ts
```

Database/API acceptance scenarios are documented in the root README and can be exercised against the local Compose stack. Live gateway, Telegram, and Happ-client tests are blocked intentionally because increment 1 contains no credentials or live integration.
