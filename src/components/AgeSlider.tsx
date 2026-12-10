import { useEffect } from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";
import { Haptics, ImpactStyle } from "@capacitor/haptics";

export const MIN_AGE = 18;
export const MAX_AGE = 65;
const DEFAULT_AGE = 28;

/** Whole years between a YYYY-MM-DD date of birth and today (same maths as the signup flow's age check). */
export function ageFromDateOfBirth(dob: string): number | null {
  const m = dob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || m[1] === "0000" || m[2] === "00" || m[3] === "00") return null;
  // Read the parts as written: new Date("YYYY-MM-DD") is UTC midnight, which is the previous day in the Americas and made
  // everyone one year older on 31 December.
  const today = new Date();
  const [by, bm, bd] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let age = today.getFullYear() - by;
  const monthDiff = today.getMonth() + 1 - bm;
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < bd)) age--;
  return age;
}

/** The slider asks for an age, the rest of the app stores a date of birth: 1 January of the matching year gives exactly that age today. */
export function dateOfBirthFromAge(age: number): string {
  return `${new Date().getFullYear() - age}-01-01`;
}

interface AgeSliderProps {
  /** YYYY-MM-DD, same contract as BirthdayPicker. */
  value: string;
  onChange: (value: string) => void;
}

/**
 * Drag to pick an age instead of choosing year, month and day. Emits the same YYYY-MM-DD string BirthdayPicker did,
 * so the rest of the signup flow (18+ check, saving to profiles_private) is unchanged. Starts on a default age so
 * Continue is available straight away; the range starts at 18 because SHAKE is 18+.
 */
export function AgeSlider({ value, onChange }: AgeSliderProps) {
  const current = ageFromDateOfBirth(value);
  const age = current === null ? DEFAULT_AGE : Math.min(MAX_AGE, Math.max(MIN_AGE, current));

  useEffect(() => {
    if (current === null) onChange(dateOfBirthFromAge(DEFAULT_AGE));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleChange = (v: number[]) => {
    const next = v[0];
    if (next === age) return;
    onChange(dateOfBirthFromAge(next));
    Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
  };

  return (
    <div className="w-full select-none">
      <div className="text-center font-black leading-none tracking-tight text-black" style={{ fontSize: 76 }} aria-live="polite">
        {age}
        {age === MAX_AGE ? "+" : ""}
      </div>
      <SliderPrimitive.Root
        className="relative mt-5 flex h-9 w-full touch-none items-center"
        min={MIN_AGE}
        max={MAX_AGE}
        step={1}
        value={[age]}
        onValueChange={handleChange}
        aria-label="Age"
      >
        <SliderPrimitive.Track className="relative h-3 w-full grow overflow-hidden rounded-full bg-sky-100">
          <SliderPrimitive.Range className="absolute h-full rounded-full bg-gradient-to-r from-sky-400 to-sky-500" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb className="block h-9 w-9 rounded-full border-[3px] border-sky-500 bg-white shadow-lg outline-none transition-transform active:scale-110 focus-visible:ring-2 focus-visible:ring-sky-300" />
      </SliderPrimitive.Root>
      <div className="mt-1 flex justify-between px-1 text-sm font-medium text-gray-500">
        <span>{MIN_AGE}</span>
        <span>30</span>
        <span>45</span>
        <span>{MAX_AGE}+</span>
      </div>
    </div>
  );
}
