// Direction cues: each common one ("That's to your right.") is its own short sentence, rendered on the Mac like the
// rest of the narration (server/src/speech.ts) and sent to every phone at launch.

/** A direction cue as its own sentence, said after the sentence naming the place: "That's to your right." */
export const cueSentence = (phrase: string) => `That's ${phrase.replace(/^(ahead|behind you) (to your|to the) (left|right)$/, "$1, $2 $3")}.`;
/** Every cue sentence a walk can need without a distance: the eight sides of you, and the compass when there's no heading. */
export const BANKED_CUES = [
  ...["ahead of you", "ahead to your right", "to your right", "behind you to the right", "behind you", "behind you to the left", "to your left", "ahead to your left"],
  ...["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"].map((c) => `to the ${c}`),
  "right here",
].map(cueSentence);
