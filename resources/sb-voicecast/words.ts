/*
 * How each spell is said, and how the speech model tends to write it down when it hears it.
 * The id is the name the wand casts by. Owners add their own in voicecast.json ("words").
 */
export const WORDS: Record<string, string[]> = {
  Accio: ['accio', 'akio', 'achio', 'a kiyo', 'axio', 'a cher'],
  ArrestoMomentum: ['arresto momentum', 'a resto momentum'],
  AvadaKedavra: ['avada kedavra', 'a vada kadavora', 'avada cadavra'],
  Confringo: ['confringo', 'con fringo'],
  Crucio: ['crucio', 'crusio', 'cruiseo'],
  Depulso: ['depulso', 'dip also', 'deparso'],
  Descendo: ['descendo', 'de sendo'],
  Diffindo: ['diffindo', 'definedo', 'de findo'],
  Expelliarmus: ['expelliarmus', 'expel i amus', 'expelli armus', 'its billiamis'],
  Expulso: ['bombarda', 'bom barda', 'expulso'],
  Flipendo: ['flipendo', 'fly pendo', 'flip endo'],
  Glacius: ['glacius', 'glasius', 'glayseus'],
  Imperius: ['imperio', 'imperius'],
  Incendio: ['incendio', 'in sendio', 'sendia'],
  Levioso: ['levioso', 'levayaso', 'levi oso'],
  Lumos: ['lumos', 'loomos', 'low mos', 'lemos'],
  Oppugno: ['oppugno', 'a pugno', 'up on now'],
  Protego: ['protego', 'protigo', 'protaygo', 'protegr'],
  Reparo: ['reparo', 'repero'],
  Revelio: ['revelio', 'rivalio'],
  Wingardium: ['wingardium leviosa', 'wingardium', 'wing guardium levayasa'],
};
