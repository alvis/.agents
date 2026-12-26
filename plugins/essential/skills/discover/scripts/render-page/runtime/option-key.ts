/**
 * the keys that choose an option, in the order options are drawn.
 *
 * the renderer prints them and the runtime listens for them, so both read this
 * one list. J and K are not in it: they move between questions, and an option
 * wearing either would show a key that leaves it behind.
 */
export const OPTION_KEYS = "abcdefghilmnopqrstuvwxyz";
