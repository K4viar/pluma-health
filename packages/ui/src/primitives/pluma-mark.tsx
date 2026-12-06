const PRIMARY_PLUME_1 =
  "M 192,444 C 170,477 181,493 193,512 C 203,528 207,543 201,558 C 226,525 208,498 199,479 C 193,466 190,454 192,444 Z";

const PRIMARY_PLUME_2 =
  "M 690,126 C 657,187 589,173 523,198 C 486,212 455,235 435,258 C 449,232 473,212 505,196 C 389,221 298,288 263,377 C 296,338 337,309 379,298 C 295,343 243,405 237,482 C 225,450 233,406 250,373 C 213,408 195,450 214,494 C 221,511 221,529 217,538 C 266,454 324,394 397,355 C 449,327 495,310 519,297 C 532,289 539,279 536,269 Q 534,260 525,253 Q 553,263 578,236 Q 554,262 565,285 Q 547,278 536,286 C 503,312 466,332 425,355 C 329,410 260,479 204,558 C 181,595 151,637 147,659 C 145,669 149,677 157,671 C 173,660 183,624 196,602 C 235,533 274,468 333,438 C 393,409 442,420 485,417 C 508,415 526,410 540,405 C 504,411 481,401 446,401 Q 425,400 405,402 C 451,386 512,402 560,381 C 604,362 635,318 650,267 C 619,307 587,331 548,336 C 619,307 680,226 690,126 Z";

const SECONDARY_PLUME =
  "M 202,584 C 233,536 268,475 331,448 C 394,420 453,435 497,428 C 535,423 567,409 584,389 C 577,427 542,462 498,476 C 467,486 439,482 404,476 C 443,489 480,496 514,482 C 478,507 444,509 407,503 C 370,496 333,494 301,505 C 344,498 380,517 416,515 C 382,524 351,519 322,522 C 269,525 236,546 202,584 Z";

export function PlumaMark({
  size = 20,
  variant = "brand",
  className = "",
  label,
}: {
  size?: number;
  variant?: "brand" | "monochrome";
  className?: string;
  label?: string;
}) {
  const isMonochrome = variant === "monochrome";
  return (
    <svg
      width={size}
      height={size}
      viewBox="110 95 615 615"
      fill="none"
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <g className={isMonochrome ? undefined : "fill-[#086563] dark:fill-[#5ac4ac]"}>
        <path d={PRIMARY_PLUME_1} fill={isMonochrome ? "currentColor" : undefined} />
        <path d={PRIMARY_PLUME_2} fill={isMonochrome ? "currentColor" : undefined} />
      </g>
      <path
        d={SECONDARY_PLUME}
        fill={isMonochrome ? "currentColor" : undefined}
        opacity={isMonochrome ? 0.6 : undefined}
        className={isMonochrome ? undefined : "fill-[#65b5ab] dark:fill-[#33877a]"}
      />
    </svg>
  );
}
