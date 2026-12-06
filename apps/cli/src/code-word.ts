/**
 * The code word of an approval (ADR-0020): two short words derived from the first two bytes of the pending hash, typed by the human
 * after the diff was read to the end. Pure, and the same in every language: the list is fixed, lower-case ASCII, so it
 * can be typed on every keyboard.
 * The word is a human gesture, not a secret and not the binding: the approval itself is still made with the whole
 * hash, re-read after the last keystroke (`matchesGesture` returns it).
 *
 * The list never changes order or content without a new derivation label: the word shown must be the word checked.
 */
// 256 words, 3 to 7 letters; none is made of the letters a–f only (it could be read as a hash).
export const CODE_WORDS: readonly string[] = (
  'acorn album alarm amber angel anvil apple arrow atlas badge bagel baker banjo barn basil beach ' +
  'bell berry bison blue boat bolt book boot bowl brick bridge broom brush bucket bugle bunny ' +
  'cabin cable cactus camel candle canoe canyon card carpet carrot castle cedar chair chalk cherry chess ' +
  'cliff clock cloud clover coast cobra cocoa comet coral corn couch crane crown cube curry daisy ' +
  'delta desk diary dingo disco dog dolphin donkey door dragon drum duck eagle earth echo elbow ' +
  'elk ember engine fabric falcon farm fern ferry field finch flag flame flute forest fork fox ' +
  'frog fruit garden garlic gecko ginger glass globe glove goat gold goose grape green guitar hammer ' +
  'harbor hat hawk hazel helmet hill honey horn horse hotel house igloo ink iris iron island ' +
  'ivory jacket jaguar jazz jelly jewel judo juice jungle kayak kettle kite kiwi koala ladder lake ' +
  'lamp laser lemon lilac lime lion lizard llama lotus lunar magnet mango maple marble market mask ' +
  'melon meteor mint mirror monkey moon moss motor mouse mural music navy nest ninja north novel ' +
  'nugget oak oasis ocean olive onion opera orange orbit otter owl oyster paint palm panda panel ' +
  'paper parrot peach pearl pedal pencil pepper piano pilot pine pink pizza planet plum pocket pond ' +
  'pony potato prism puma pumpkin purple quartz rabbit radar radio rain raven red ribbon river robin ' +
  'robot rocket rope rose ruby saddle salad salmon sand scarf sheep shell silver skate snow sofa ' +
  'solar spoon square star stone storm sugar sunny swan table tango tiger toast tomato torch tower'
).split(' ');

const HASH = /^[0-9a-f]{12,64}$/;

/** The first two bytes of the artifact binding choose the two words. */
export function codeWord(hash: string): string {
  const [first, second] = Buffer.from(hash.slice(0, 4), 'hex');
  return `${CODE_WORDS[first!]!}-${CODE_WORDS[second!]!}`;
}

/** What was typed is the code word of `hash`: case and the spaces around are forgiven, the hyphen may be a space. */
export function matchesCodeWord(typed: string, hash: string): boolean {
  if (!HASH.test(hash.toLowerCase())) return false;
  const m = /^([a-z]+)(?:\s*[-_]\s*|\s+)([a-z]+)$/.exec(typed.normalize('NFKC').trim().toLowerCase());
  return m !== null && `${m[1]}-${m[2]}` === codeWord(hash);
}

/**
 * The typed gesture of an approval: the code word of `binding`, or the 12-to-64 character beginning of `binding`
 * (spaces anywhere and upper case forgiven, like `taskquoin approve --expect`). Returns the whole binding — what is
 * handed to `approve` — or undefined.
 */
export function matchesGesture(typed: string, binding: string): string | undefined {
  const full = binding.toLowerCase();
  if (matchesCodeWord(typed, full)) return full;
  const hex = typed.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  return /^[0-9a-f]{12,64}$/.test(hex) && full.startsWith(hex) ? full : undefined;
}
