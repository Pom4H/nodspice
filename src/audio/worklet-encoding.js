// Some AudioWorkletGlobalScope implementations omit the UTF-8 APIs used by wasm-bindgen.
import { TextEncoder, TextDecoder } from 'text-encoding-utf-8/src/encoding.js';
globalThis.TextEncoder ??= TextEncoder;
globalThis.TextDecoder ??= TextDecoder;
