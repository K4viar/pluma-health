import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getAiSettings, queryKeys } from "../../lib/api";

export function useNeedsTranscription(enabled: boolean) {
  const providers = useQuery({ queryKey: queryKeys.aiSettings, queryFn: getAiSettings, enabled });
  return enabled && providers.isSuccess && !providers.data.stt;
}

export function TranscriptionSettingsLink() {
  return (
    <Link
      to="/settings"
      search={{ section: "ai" }}
      className="text-sm font-medium text-clinical-primary underline underline-offset-2"
    >
      Configurar transcrição
    </Link>
  );
}
