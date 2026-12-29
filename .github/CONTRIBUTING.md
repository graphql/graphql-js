# Contributing to graphql-js

We want to make contributing to this project as easy and transparent as
possible. Hopefully this document makes the process for contributing clear and
answers any questions you may have.

## Issues

We use GitHub issues to track public bugs and requests. Please ensure your bug
description is clear and has sufficient instructions to be able to reproduce the
issue. The absolute best way to do that is to add a failing test to our test suite via a pull request, but a reduced test case on a site like [StackBlitz](https://stackblitz.com/) or [CodeSandbox](https://codesandbox.io/) is also very helpful.

## Pull Requests

All active development of graphql-js happens on GitHub. We actively welcome
your [pull requests](https://help.github.com/articles/creating-a-pull-request).

### Considered Changes

Since graphql-js is a reference implementation of the
[GraphQL spec](https://graphql.github.io/graphql-spec/), only changes which comply
with this spec will be considered. If you have a change in mind which requires a
change to the spec, please consider opening an
[issue](https://github.com/graphql/graphql-spec/issues/) against the spec and/or attending a [GraphQL Working Group meeting](https://github.com/graphql/graphql-wg) to discuss your proposed change. See the [contribution guide of the specification](https://github.com/graphql/graphql-spec/blob/main/CONTRIBUTING.md) for further information. Stage 1 and 2 proposals may be implemented within graphql-js behind a feature flag.

### GraphQL Specification Membership Agreement

This repository is managed by EasyCLA. Project participants must sign the free [GraphQL Specification Membership agreement](https://preview-spec-membership.graphql.org) before making a contribution. You only need to do this one time, and it can be signed by [individual contributors](https://individual-spec-membership.graphql.org/) or their [employers](https://corporate-spec-membership.graphql.org/).

To initiate the signature process please open a PR against this repo. The EasyCLA bot will block the merge if we still need a membership agreement from you.

You can find [detailed information here](https://github.com/graphql/graphql-wg/tree/main/membership). If you have issues, please email [operations@graphql.org](mailto:operations@graphql.org).

If your company benefits from GraphQL and you would like to provide essential financial support for the systems and people that power our community, please also consider membership in the [GraphQL Foundation](https://foundation.graphql.org/join).

### Getting Started

1. Fork this repo by using the "Fork" button in the upper-right

2. Check out your fork

   ```sh
   git clone git@github.com:your_name_here/graphql-js.git
   ```

3. Install or Update all dependencies

   ```sh
   npm install
   ```

4. Get coding! If you've added code, add tests. If you've changed APIs, update
   any relevant documentation or tests. Ensure your work is committed within a
   feature branch.

5. Ensure all tests pass

   ```sh
   npm test
   ```

## Coding Style

This project uses [Prettier](https://prettier.io/) for standard formatting. To
ensure your pull request matches the style guides, run `npm run prettier`.

- 2 spaces for indentation (no tabs)
- 80 character line length strongly preferred.
- Prefer `'` over `"`
- ES6 syntax when possible. However do not rely on ES6-specific functions to be available.
- Use [TypeScript](https://www.typescriptlang.org).
- Use semicolons;
- Trailing commas,
- Avd abbr wrds.

## Documentation

The documentation website is published from the `17.x.x` branch. Website source
lives under `website/`, with general guides in `website/pages/docs` and upgrade
guides in `website/pages/upgrade-guides`.

The API reference pages under `website/pages/api-v*/` are generated during
website builds and are not committed. The build uses the working tree for the
current major and fetches the other documented release branches. Updates to
those branches appear on the next website deployment. The production build
includes the generated pages in `website/out`; the existing website deployment
publishes that output. The build does not commit or push generated source files
back to the release branches.

Install dependencies and build from the website package:

```bash
cd website
npm ci --ignore-scripts
npm run build
```

Use `npm run dev` instead of `npm run build` to start the development server.
Both commands generate API docs first and require network access.

To generate API pages separately from `website/`, specify one or more source refs:

```bash
npm run generate:docs -- local
```

Each argument is either `local` or a local git ref such as a branch, tag, SHA,
or `HEAD`. For git refs, the generator creates detached temporary worktrees. For
`local`, it snapshots the current working tree, including uncommitted changes.
The generator infers the major version from each source's `package.json`, writes
the corresponding `api-v*` output directory, and fails if more than one input
resolves to the same major version.

### Executable API examples

Run `npm run check:examples` to execute JSDoc `@example` code fences in `src`
against the built npm package. CI runs the same check on the latest supported
Node.js version.

Executable examples must use TypeScript, with a `ts` or `typescript` fence.
Each fence is a separate ES module: include its imports and setup. All examples
are type checked against the built package before execution, using the
repository's TypeScript settings except `noUnusedLocals`. Examples must both
type check and run successfully. Use optional chaining for optional values or
`assert` to check and narrow required values, rather than non-null assertions.
Only `graphql` and `gql` fences are excluded from execution. Examples without
expectations are still type checked and run as smoke tests.

Add a fenced example under `@example` in the API's JSDoc comment. Use trailing
comments to describe expected results:

````ts
/**
 * Parses a GraphQL document.
 * @example
 * ```ts
 * import { parse } from 'graphql';
 *
 * parse('{ hello }').kind; // => 'Document'
 * parse('invalid'); // throws an error
 * parse('{ hello }'); // does not throw
 * ```
 */
````

Annotations can follow an expression statement or a variable declaration.
On a declaration, `// =>` compares the initializer's result and the variable
keeps that value:

```ts
import { parse } from 'graphql';

const kind = parse('{ hello }').kind; // => 'Document'
kind.toLowerCase(); // => 'document'
```

Use one initialized variable declaration per annotation. Destructuring checks the
whole initializer's result before assigning its properties to the variables.
When an initializer is expected to throw, its variables are left `undefined`.

Top-level `await` is supported. Inside an example fence, an async result can be
checked like this:

```ts
import { buildSchema, graphql } from 'graphql';

const schema = buildSchema('type Query { hello: String }');
const result = await graphql({
  schema,
  source: '{ hello }',
  rootValue: { hello: () => 'world' },
});

result; // => { data: { hello: 'world' } }
```

For an expected promise rejection, use
`await Promise.reject(new Error('expected')); // throws an error`.

Keep the expected expression on the same line as `// =>`. For a multiline value,
define a variable and reference it in the expectation:

```ts
import { buildSchema, printSchema } from 'graphql';

const schema = buildSchema('type Query { hello: String }');
const expected = `type Query {
  hello: String
}`;

printSchema(schema); // => expected
```

Comparisons use the existing `expectJSON` test helper. It calls `toJSON` methods
and compares object properties, including GraphQL's null-prototype dictionaries.
Missing properties and properties set to `undefined` remain distinct.

Assertions can appear inside callbacks, functions, loops, and conditional blocks.
Every annotated expression must execute at least once before the example finishes:

```ts
import { parse, visit } from 'graphql';

visit(parse('{ greeting }'), {
  Field(node) {
    node.name.value; // => 'greeting'
  },
});
```

An uncalled callback or a skipped branch containing an assertion fails the check.
Await asynchronous work so its assertions run before the example finishes.
Repeated calls to one assertion do not compensate for another that never runs.

Invalid annotations and unexpected errors fail the check, with the example's
source file and line in the output.
Examples run sequentially and share GraphQL module state. They should not
interfere with one another.

## Review and Merge Process

- Pull requests are required to pass all tests and checks before they can be merged.
- Ideally, pull requests should be reviewed by _at least two_ members of the [`@graphql/graphql-js-reviewers`](https://github.com/orgs/graphql/teams/graphql-js-reviewers) team before they are merged, preferably from separate organizations. For more complex pull requests, a larger cohort of reviewers is suggested.
- Any reviewer may request that the topic be brought for more in depth discussion at a [GraphQL JS Working Group meeting](https://github.com/graphql/graphql-js-wg/), where decisions will be made by consensus.
- A PR that has been merged without discussion at a GraphQL JS Working Group meeting can be revisited in any subsequent meeting; the PR may be reverted as a result of that discussion.

## Discussion

Feel free to reach out via the [graphql-js channel](https://discord.com/channels/625400653321076807/862957336082645006) on the [official Discord server](https://discord.graphql.org/) to discuss issues, pull requests, or anything graphql-js related.

## Releasing a v18 alpha

`18-alpha` may be rebased on `17.x.x`. Target alpha changes at `18-alpha`
and use the normal PR labels. Keep the version bumps when rebasing. Leave
existing release tags on the commits that were published. If a v17 version
bump conflicts, keep the alpha version in both package files and regenerate
`src/version.ts` with `node resources/gen-version.ts`.

The branch starts at the unpublished `18.0.0-alpha.0`. To prepare the first
release, start with a clean `18-alpha` tracking the current upstream branch.
On a fresh checkout, run `npm ci --ignore-scripts` first so the release
script can load its dependencies. Set `GH_TOKEN` for the changelog.

```bash
git switch 18-alpha
git switch -c release-v18.0.0-alpha.1
npm run release:prepare -- 18-alpha prerelease --preid alpha
```

For later alphas, use a new release branch name and the same command.
The changelog starts at the previous version bump in the rebased history.
If needed, pass `--fromRev <commit>` before `18-alpha` to set a different
first-parent starting point.

Open a PR into `18-alpha`, wait for CI, then merge. The release workflow
skips branch creation and force pushes. Check the version and commit before
approving the `release` environment. Its deployment policy must allow the
branch. The workflow publishes a prerelease to npm under `alpha`, to JSR,
and to GitHub. The `latest` tag and the `npm` and `deno` branches stay on v17.

## License

By contributing to graphql-js, you agree that your contributions will be
licensed under its [MIT license](../LICENSE).
