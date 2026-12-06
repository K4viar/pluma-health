import { AppError } from "@medsuite/shared/errors";

export class ArchiveHoldConflict extends AppError {
  constructor() {
    super(
      "A restauração substituiria uma gravação sob preservação legal. Use uma cópia que preserve a autorização e a ordem de guarda, ou restaure em um cofre separado.",
      409,
    );
  }
}
