/** Fixed colour order for versions in Compare (validated categorical palette, dark steps). */
export const TRACK_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];

/** A version's colour follows the version (its place in the list), never its rank. */
export const trackColor = (index: number) => TRACK_COLORS[index % TRACK_COLORS.length];
