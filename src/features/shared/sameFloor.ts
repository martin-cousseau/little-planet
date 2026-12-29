/** The mezzanine is above the ground floor, not next to it. A platform is only a step away. In elevation steps. */
const SAME_FLOOR = 1.5;

/** Whether two heights are close enough for what is at one of them to be in reach from the other. */
export const onSameFloor = (a: number, b: number) => Math.abs(a - b) <= SAME_FLOOR;
