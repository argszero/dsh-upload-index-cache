/**
 * One image, one whole-index parse — and the memo that removes the parse without
 * touching anything the parser decides.
 *
 * ## The gap this closes
 *
 * Resolving a retained image to its DeepSeek file id costs a **whole-index read
 * and re-validation**, per image, per HTTP attempt:
 *
 * ```
 * adapter.ts:95   prepareFileIds(messages, versions, files)
 * images.ts:99      for each image reference: await files.resolve(...)
 * request-files.ts:116  resolve → DeepSeekFileStore.ensureUploaded
 * file-store.ts:188     ensureUploadedOnce → (:200) this.index.get(scope, variantId, now, margin)
 * upload-index.ts:149   get() → (:123) load() = readFile + parse + validate + linear .find
 * ```
 *
 * The store's `inflight` map deduplicates only while an upload promise has not
 * settled, so it does not help a session whose images are already uploaded —
 * which is every request after the first. Measured on the published
 * `0.2.1-alpha.1` bundle with a 500-record index, that read-and-parse is 99.3% of
 * a lookup; the linear `.find` is 0.7%.
 *
 * Reported as #8814, with the fix and a keyless benchmark, by the person who
 * profiled it.
 *
 * ## What this plugin does, and what it refuses to do
 *
 * It **memoizes `load()`** — the read and the parse — and re-reads only when the
 * file's identity (`ino`, `size`, `mtimeMs`) changes, which every local write
 * does because writes go through `writeFileAtomic`'s rename. It does **not**
 * re-implement the parser, the expiry rule, the lock, the atomic write or the v3
 * format, and it does not patch `get()`: the linear scan stays core's, so the
 * total saving is bounded by what a memo of `load()` can honestly claim (99.3%
 * of the lookup, minus the ~2.3% a `stat` costs). A cache that also guessed at
 * `get()`'s semantics would be a reimplementation of the thing it is speeding
 * up, and its disagreements with core would surface as expired file ids.
 *
 * ## Where it attaches, and why it has to work for it
 *
 * `DeepSeekUploadIndex` is not a cordis service: the deepseek host constructs
 * `DeepSeekAdapter` with no `resolveFiles`, and the adapter constructs a store
 * that constructs the index — a private field of a private field. So the plugin
 * finds live instances (`src/discover.ts` states both seams, one public, one
 * best-effort) and patches the **instance**, never a prototype: a prototype
 * belongs to whichever copy of the package happened to be imported, and patching
 * the wrong copy is the failure mode this repository has already produced twice.
 *
 * Instances constructed outside a registered adapter — a plugin building its own
 * `DeepSeekFileStore`, a test — are **not** covered, and the plugin says so
 * instead of implying otherwise.
 *
 * ## Why it is not a one-line monkey patch
 *
 * Because "how often is this read in *your* deployment" is a question with a
 * different answer on every deployment, and a silent cache answers it by
 * assumption. `mode: 'observe'` counts the same lookups and patches nothing;
 * `observe` is meant to be run first. The counters and the coverage report are
 * exposed as a service for the same reason: this plugin's honest claim is not
 * "it is fast now", it is "*this many* reads were served from *this* identity,
 * and *these* places are not covered".
 *
 * Fail-open throughout: a discovery or a bookkeeping error is logged once and
 * the ordinary read happens. A cache whose bug froze every image lookup would be
 * a worse failure than the cost it removes.
 *
 * @module @argszero/dsh-upload-index-cache
 */
import type { Context } from '@deepseek-ai/cordis';
import type { MemoCounters, MemoSettings } from './cache.ts';
import type { TargetSource } from './discover.ts';
import type { CacheMode, Config } from './config.ts';
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "upload-index-cache";
/**
 * The service this plugin reads. The deepseek provider's index is reachable only
 * through the LLM registry, so the registry is a hard requirement — without it
 * there is nothing to cover and mounting later is not better than not mounting.
 */
export declare const inject: string[];
export type { CacheMode, Config, Settings } from './config.ts';
export { defaultConfig, normalizeConfig } from './config.ts';
export type { IndexIdentity, IndexLike, LoadFunction, MemoCounters, MemoSettings } from './cache.ts';
export { LoadMemo, asIndexLike, identityOf, readIdentity, sameIdentity } from './cache.ts';
export type { IndexTarget, TargetSource } from './discover.ts';
export { adaptersOf, discover, inScope, indexOfAdapter } from './discover.ts';
/** One covered index, as the report names it. */
export interface CoveredTarget {
    /** The index's own path. */
    readonly path: string;
    /** The seam that found it. */
    readonly source: TargetSource;
}
/** An index the plugin found but did not cover, and why. */
export interface SkippedTarget {
    readonly path: string;
    readonly reason: string;
}
/**
 * What the plugin covered, and — the part a reader needs — what it did not.
 *
 * `notCovered` is not decoration. A performance plugin that reports only its
 * wins leaves an operator unable to tell "the cache is working" from "the cache
 * found nothing to work on", and those two look identical in a latency graph.
 */
export interface CacheCoverage {
    /** Adapters handed to the plugin by either seam, across all passes. */
    readonly adaptersSeen: number;
    /** Of those, the ones holding an index this plugin could reach. */
    readonly adaptersWithoutIndex: number;
    /** Discovery passes run (mount plus one per `llm/adapters-updated`). */
    readonly passes: number;
    /** Indexes the plugin is retaining documents for. */
    readonly covered: readonly CoveredTarget[];
    /** Indexes found and deliberately left alone in `observe` mode. */
    readonly observed: readonly CoveredTarget[];
    /** Indexes found, in scope, and not covered, with the reason. */
    readonly skipped: readonly SkippedTarget[];
    /** Things this plugin structurally cannot see, stated on every report. */
    readonly notCovered: readonly string[];
}
/** The read-only view `mode: 'observe'` and the tests both use. */
export interface CacheSnapshot {
    readonly mode: CacheMode;
    readonly counters: MemoCounters;
    readonly coverage: CacheCoverage;
    readonly settings: MemoSettings;
}
/** The service this plugin provides. */
export interface UploadIndexCacheService {
    /** Counters and coverage, as of now. */
    snapshot(): CacheSnapshot;
    /** Zero the counters and drop every retained document. */
    reset(): void;
}
/**
 * Mount the plugin.
 *
 * `config` is whatever a loader entry passed, or `undefined` when it passed
 * nothing, so the default lives here. It cannot live in an exported `Config`:
 * Cordis reads `Config['~standard'].validate` off a plugin's `Config`, and a
 * plain defaults object has no such property, so naming one there makes the mount
 * throw before this function is called.
 * @param ctx - the plugin context.
 * @param config - the plugin configuration.
 */
export declare function apply(ctx: Context, config?: Config): void;
/**
 * The object a loader entry mounts: `vendor/loader` normalises a plugin module
 * with `exports.default ?? exports` and hands this to `ctx.plugin`, which reads
 * `Config['~standard'].validate` off it when it is present.
 *
 * `Config: defaultConfig` used to be exported here. `defaultConfig` is a plain
 * object rather than a schema, so the lookup found no `~standard` and every mount
 * of the installed package died with `TypeError: Cannot read properties of
 * undefined (reading 'validate')` before `apply` ran. The defaults reach a mount
 * through `apply(ctx, config = {})` instead, and the convention in this
 * repository's own packages is a real schema (`export const Config = z.object(…)`)
 * or no `Config` at all — never a plain object.
 */
declare const _default: {
    name: string;
    inject: string[];
    apply: typeof apply;
};
export default _default;
//# sourceMappingURL=index.d.ts.map