import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { resolvePreviousReleaseTag } from "./resolve-previous-release-tag.ts";

it.effect("selects the latest earlier stable tag and ignores nightlies", () =>
  Effect.gen(function* () {
    const previous = yield* resolvePreviousReleaseTag("stable", "v1.2.0", [
      "v1.1.0",
      "v1.1.1-nightly.20260619.1",
      "v1.1.2",
      "v1.2.0",
    ]);

    assert.equal(previous, "v1.1.2");
  }),
);

it.effect("accepts legacy nightly tags when selecting the previous nightly", () =>
  Effect.gen(function* () {
    const previous = yield* resolvePreviousReleaseTag("nightly", "v1.2.0-nightly.20260620.2", [
      "nightly-v1.2.0-nightly.20260620.1",
      "v1.1.0-nightly.20260619.9",
    ]);

    assert.equal(previous, "nightly-v1.2.0-nightly.20260620.1");
  }),
);

it.effect("keeps preview tags in their own series", () =>
  Effect.gen(function* () {
    const previous = yield* resolvePreviousReleaseTag("preview", "v1.2.0-preview.20260620.2", [
      "v1.2.0-nightly.20260620.3",
      "v1.2.0-preview.20260620.1",
      "v1.1.9",
    ]);
    assert.equal(previous, "v1.2.0-preview.20260620.1");

    const stable = yield* resolvePreviousReleaseTag("stable", "v1.2.0", [
      "v1.1.9",
      "v1.2.0-preview.20260620.1",
    ]);
    assert.equal(stable, "v1.1.9");
  }),
);

it.effect("orders -pear.N tags after their base upstream tag in the stable series", () =>
  Effect.gen(function* () {
    const firstPear = yield* resolvePreviousReleaseTag("stable", "v0.1.16-pear.1", [
      "v0.1.15",
      "v0.1.16",
      "v0.1.16-nightly.20261217.1",
      "v0.1.16-preview.20261217.1",
      "v0.1.16-pear.0",
      "v0.1.16-pear.1",
    ]);
    assert.equal(firstPear, "v0.1.16");

    const secondPear = yield* resolvePreviousReleaseTag("stable", "v0.1.16-pear.2", [
      "v0.1.15",
      "v0.1.16",
      "v0.1.16-pear.1",
      "v0.1.16-pear.2",
    ]);
    assert.equal(secondPear, "v0.1.16-pear.1");

    const nextUpstream = yield* resolvePreviousReleaseTag("stable", "v0.1.17", [
      "v0.1.16",
      "v0.1.16-pear.1",
      "v0.1.16-pear.2",
    ]);
    assert.equal(nextUpstream, "v0.1.16-pear.2");

    const nextUpstreamPear = yield* resolvePreviousReleaseTag("stable", "v0.1.17-pear.1", [
      "v0.1.16",
      "v0.1.16-pear.1",
      "v0.1.16-pear.2",
    ]);
    assert.equal(nextUpstreamPear, "v0.1.16-pear.2");

    const invalidPear = yield* resolvePreviousReleaseTag("stable", "v0.1.16-pear.0", [
      "v0.1.16",
    ]).pipe(Effect.flip);
    assert.equal(invalidPear._tag, "InvalidReleaseTagError");
  }),
);
