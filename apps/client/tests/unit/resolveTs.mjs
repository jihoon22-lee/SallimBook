import { registerHooks } from "node:module";

/* Screens import each other without a file extension, as Vite resolves them. */
registerHooks({
  resolve(specifier, context, nextResolve) {
    const bare = /^\.{1,2}\//.test(specifier) && !/\.[a-z]+$/.test(specifier);
    return nextResolve(bare ? `${specifier}.ts` : specifier, context);
  },
});
