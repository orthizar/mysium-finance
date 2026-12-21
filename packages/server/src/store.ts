import { storeFromEnv, type BlobStore } from "@finance/core";

let store: BlobStore | undefined;

/** The store of original documents, built from the environment on first use (the backend and the worker: at startup). */
export const blobs = (): BlobStore => (store ??= storeFromEnv());
