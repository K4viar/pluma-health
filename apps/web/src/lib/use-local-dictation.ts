import { useLayoutEffect, useRef, useState } from "react";

type DictationState = "idle" | "checking" | "listening" | "unsupported" | "error";

export function useLocalDictation(enabled: boolean | string = true) {
  const [state, setState] = useState<DictationState>("idle");
  const current = useRef<SpeechRecognition | null>(null);

  const authority = useRef<boolean | string>(false);
  useLayoutEffect(() => {
    authority.current = enabled;
    if (!enabled) return undefined;
    return () => {
      authority.current = false;
      const instance = current.current;
      current.current = null;
      if (instance) {
        // A permission change can occur while the local language check is pending.
        try {
          instance.stop();
        } catch {
          /* recognition has not started */
        }
        setState("idle");
      }
    };
  }, [enabled]);

  async function toggle(onResult: (text: string) => void) {
    if (!enabled || authority.current !== enabled) return;
    if (current.current) {
      current.current.stop();
      return;
    }
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Recognition?.available) {
      setState("unsupported");
      return;
    }
    let instance: SpeechRecognition;
    try {
      instance = new Recognition();
    } catch {
      setState("error");
      return;
    }
    if (!("processLocally" in instance)) {
      setState("unsupported");
      return;
    }
    current.current = instance;
    setState("checking");
    try {
      const lang = "pt-BR";
      const availability = await Recognition.available({ langs: [lang], processLocally: true });
      if (current.current !== instance) return;
      if (availability !== "available") {
        current.current = null;
        setState("unsupported");
        return;
      }
      instance.processLocally = true;
      if (instance.processLocally !== true) {
        current.current = null;
        setState("unsupported");
        return;
      }
      instance.lang = lang;
      instance.continuous = true;
      instance.interimResults = false;
      instance.addEventListener("result", (event) => {
        if (current.current !== instance) return;
        const text = Array.from(event.results)
          .slice(event.resultIndex)
          .map((result) => result[0]?.transcript.trim() ?? "")
          .filter(Boolean)
          .join(" ");
        if (text) onResult(text);
      });
      instance.addEventListener("error", () => {
        if (current.current !== instance) return;
        current.current = null;
        setState("error");
      });
      instance.addEventListener("end", () => {
        if (current.current !== instance) return;
        current.current = null;
        setState("idle");
      });
      instance.start();
      setState("listening");
    } catch {
      if (current.current === instance) {
        current.current = null;
        setState("error");
      }
    }
  }
  return { state, toggle };
}

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }

  interface SpeechRecognitionConstructor {
    new (): SpeechRecognition;
    available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
  }

  interface SpeechRecognition extends EventTarget {
    addEventListener(
      type: "result",
      listener: (event: SpeechRecognitionEvent) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ): void;
    continuous: boolean;
    interimResults: boolean;
    lang: string;
    start(): void;
    stop(): void;
  }
}
