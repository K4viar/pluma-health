import escapeRegExp from "core-js-pure/actual/regexp/escape";
import toReversed from "core-js-pure/actual/array/virtual/to-reversed";
import toSorted from "core-js-pure/actual/array/virtual/to-sorted";
import findLastIndex from "core-js-pure/actual/array/virtual/find-last-index";
import "react-native-get-random-values";
import "react-native-url-polyfill/auto";
import { decode, encode } from "base-64";
import { Utf8TextDecoder, Utf8TextEncoder } from "./src/utf8-polyfill";
import { NativeModules } from "react-native";

globalThis.TextEncoder ??= Utf8TextEncoder;
globalThis.TextDecoder ??= Utf8TextDecoder;
globalThis.btoa ??= encode;
RegExp.escape ??= escapeRegExp;
globalThis.atob ??= decode;
globalThis.crypto.randomUUID ??= () => NativeModules.PlumaHubPlatform.newRequestId();
for (const [key, value] of Object.entries({ toSorted, toReversed, findLastIndex })) {
  if (!(key in Array.prototype))
    Object.defineProperty(Array.prototype, key, { value, configurable: true, writable: true });
}
Promise.withResolvers ??= function () {
  let resolve, reject;
  const promise = new this((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

const AndroidWebSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends AndroidWebSocket {
  constructor(url, protocols, options) {
    super(String(url), protocols, options);
  }
};
