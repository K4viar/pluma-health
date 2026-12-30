import { toggleFavorite } from "@pluma/medcalc-ui/shared/lib/calculatorPreferences";
import { Star } from "lucide-react";
import { Button } from "../../components/ui/primitives";

export function CalculatorFavoriteButton({
  entryKey,
  favorite,
  loading = false,
  name,
}: {
  entryKey: string;
  favorite: boolean;
  loading?: boolean;
  name: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      disabled={loading}
      aria-label={loading ? `Carregando favoritas de ${name}` : `Favoritar ${name}`}
      aria-pressed={loading ? undefined : favorite}
      onClick={() => void toggleFavorite(entryKey)}
      className="text-clinical-muted hover:text-clinical-text aria-pressed:text-clinical-warning"
    >
      <Star size={16} aria-hidden="true" fill={favorite ? "currentColor" : "none"} />
    </Button>
  );
}
