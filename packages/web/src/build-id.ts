// Set by scripts/build.ts in the bundles, so the deploy script can see that the new version runs.
declare const __BUILD_ID__: string | undefined

/** A random id of the build ("dev" when the sources run directly). It says nothing about the code. */
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev'
