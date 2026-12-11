import { makeClientRuntime } from "@pluma/client-runtime";

export const clientRuntime = makeClientRuntime((input, init) => fetch(input, init));

import.meta.hot?.dispose(() => clientRuntime.dispose());
