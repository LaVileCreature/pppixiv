// Import this first to test modules that import others with /vview paths or use a few browser globals.
import { registerHooks } from 'node:module';

let root = new URL('../../web/', import.meta.url);
registerHooks({
    resolve(specifier, context, nextResolve)
    {
        if(specifier.startsWith("/vview/"))
            specifier = new URL(specifier.substr(1), root).href;
        return nextResolve(specifier, context);
    },
});

globalThis.window = globalThis;
globalThis.location = new URL("https://www.pixiv.net/");
globalThis.DOMRect ??= class { };
globalThis.realSetTimeout = setTimeout;
globalThis.realClearTimeout = clearTimeout;

// Events sent to window.
let windowEvents = new EventTarget();
for(let name of ["addEventListener", "removeEventListener", "dispatchEvent"])
    globalThis[name] ??= windowEvents[name].bind(windowEvents);

// Settings are just kept in memory.
export function makeSettings(values={})
{
    return {
        values,
        get: (key, defaultValue) => structuredClone(values[key] ?? defaultValue),
        set: (key, value) => { values[key] = structuredClone(value); },
        addEventListener: () => { },
    };
}
