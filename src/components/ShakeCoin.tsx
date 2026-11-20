import shakeCoin from "@/assets/shake-coin-transparent.png";

/** The SHAKE coin, cropped to the coin itself (the artwork has a lot of empty space round it). Size it with className. */
export function ShakeCoin({ className = "w-8 h-8" }: { className?: string }) {
  return (
    <span className={`${className} relative inline-block overflow-hidden shrink-0`}>
      <img
        src={shakeCoin}
        alt=""
        draggable={false}
        className="absolute max-w-none"
        // the coin sits at about 49% across and 45% down in the picture and fills about a third of its width (250% keeps it whole)
        style={{ width: "250%", left: "-73%", top: "-34%" }}
      />
    </span>
  );
}
