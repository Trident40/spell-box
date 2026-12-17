/**
 * The game's own Hogwarts locations: every classroom (with its doorway and where the professor
 * paces) and the four common rooms. Positions are world centimetres, the same numbers /getloc gives.
 *
 * Each has a spot to walk to and a box: `volume` is the box's centre, its half-size on each axis,
 * and how far it's turned around the vertical (degrees). The ids are the game's own names for the
 * rooms, so they line up with the room the game reports a player standing in.
 *
 * Owners point a school place at any of these with /place use <place> <location>.
 */
export interface GameLocation {
  position: { x: number; y: number; z: number };
  volume: { center: { x: number; y: number; z: number }; extent: { x: number; y: number; z: number }; yaw: number };
  /** The bigger area it's part of (a tower, a hall). */
  parent?: string;
}

const loc = (x: number, y: number, z: number, parent: string, cx: number, cy: number, cz: number, ex: number, ey: number, ez: number, yaw: number): GameLocation => ({
  position: { x, y, z },
  volume: { center: { x: cx, y: cy, z: cz }, extent: { x: ex, y: ey, z: ez }, yaw },
  ...(parent ? { parent } : {}),
});

export const HOGWARTS_LOCATIONS: Record<string, GameLocation> = {
  HOG_Class_Alchemy: loc(350794.38, -462655.31, -87500, 'HOG_DADATower', 350794.38, -462655.41, -87406.16, 879.49, 738.54, 100.13, 26.81),
  HOG_Class_Arithmancy: loc(353755.03, -466356.78, -81900, 'HOG_CentralHall', 353755.06, -466356.84, -81678.96, 625.65, 502.52, 234.11, 24.82),
  HOG_Class_ArtAppreciation: loc(363912.06, -454464.22, -82050, 'HOG_GrandStaircaseTower', 363912.06, -454464.22, -82050, 500, 150, 150, 173.31),
  HOG_Class_Astronomy: loc(347575.66, -458731.22, -78698.16, 'HOG_AstronomyTower', 347178.28, -458675.13, -78606.63, 529.87, 531.21, 112.51, 27),
  HOG_Class_Astronomy_Patrol_Prof: loc(347576.66, -458730.22, -78698.16, 'HOG_AstronomyTower', 347179.34, -458673.94, -78606.63, 529.87, 531.21, 112.51, 27),
  HOG_Class_AstronomyEntrance: loc(348893.06, -458927.34, -78698.16, 'HOG_AstronomyTower', 348893.03, -458927.34, -78579.13, 250.45, 461.56, 125.74, 27),
  HOG_Class_AstronomyTower: loc(347287.56, -460081.56, -74855.38, 'HOG_AstronomyTower', 347569.09, -459816.59, -74767.17, 450, 450, 100, 0),
  HOG_Class_Beasts: loc(339407.38, -455341.59, -85498.9, '', 339407.38, -455341.59, -85498.9, 1219.53, 1000, 126.54, 80),
  HOG_Class_BeastsPens: loc(336949.94, -455619.81, -85530, 'HOG_Class_Beasts', 336950.03, -455619.88, -85530, 1500, 1750, 200, 0),
  HOG_Class_BeastsPensPatrolProf: loc(337724.06, -455593.78, -85549.81, 'HOG_Class_Beasts', 337724.06, -455593.78, -85549.81, 2315, 1750, 235, 0),
  HOG_Class_Charms: loc(350602.34, -459652.84, -82200, 'HOG_DADATower', 350393.53, -459242.97, -82010, 700, 694.83, 200, -63),
  HOG_Class_Charms_Patrol_Prof: loc(350567.44, -459581.34, -82200, 'HOG_DADATower', 350567.41, -459581.38, -82200, 1120.92, 793.77, 200, -63),
  HOG_Class_CharmsEntrance: loc(349562, -460010.84, -82200, 'HOG_DADATower', 349562, -460010.84, -82026.45, 777.74, 1508.85, 173.82, 26.99),
  HOG_Class_DADA: loc(348996.56, -456879.81, -84297.3, 'HOG_DADATower', 349005.41, -457209.91, -84105.34, 1125.19, 661.77, 193.53, 27),
  HOG_Class_DADA_Patrol_Prof: loc(349277.94, -457511.97, -84297.3, 'HOG_DADATower', 349035.56, -457181.94, -84107.84, 1014.38, 661.77, 193.53, 30),
  HOG_Class_DADAEntrance: loc(350243.69, -456158.97, -84298.39, 'HOG_DADATower', 350799.75, -456592.41, -84152.84, 493.75, 755.67, 303.48, 26.23),
  HOG_Class_Detention: loc(371799.56, -454102.94, -83877.14, 'HOG_SlytherinDungeonEntry', 371799.63, -454102.56, -83586.78, 713.25, 721.11, 422.21, 170),
  HOG_Class_Divination: loc(359250.53, -466714.19, -80500, 'HOG_ViaductEntrance', 359250.53, -466714.19, -80356, 513.42, 476.13, 150.46, 0),
  HOG_Class_Divination_Patrol_Prof: loc(359721.62, -467433.41, -80340, 'HOG_ViaductEntrance', 359611.62, -467493.41, -80262.25, 196.62, 141.25, 80.9, 0),
  HOG_Class_DivinationEntrance: loc(359104.28, -466395.28, -81498.59, 'HOG_ViaductEntrance', 359175.28, -466368.25, -81485.87, 181.37, 133.97, 24, 0),
  HOG_Class_Flying: loc(343022.31, -464410.69, -86371.77, 'HOG_GroundsQ', 343175.59, -465050.72, -86371.77, 814.91, 1160.26, 313.19, 27),
  HOG_Class_Flying_End: loc(339830.81, -473220.75, -86371.77, 'HOG_GroundsQ', 339830.81, -473220.75, -86371.77, 1000, 1500, 400, 27),
  HOG_Class_Herbology: loc(356199.53, -473765.19, -86796.51, 'HOG_Greenhouses', 356491.47, -474274.75, -86364.77, 1009.76, 421.24, 438.93, -63),
  HOG_Class_HerbologyPatrol: loc(356199.53, -473765.19, -86796.51, 'HOG_Greenhouses', 356311.47, -473984.75, -86414.77, 1531.87, 473.53, 391.7, -63),
  HOG_Class_HerbologyPatrolProf: loc(356035.72, -473691.94, -86796.7, 'HOG_Greenhouses', 356577.62, -474471.47, -86695.54, 809.58, 691.89, 108.93, -63),
  HOG_Class_HistoryofMagic: loc(345611.41, -464068.16, -85700, 'HOG_NorthHall', 345611.41, -464068.16, -85612.97, 824.7, 793.9, 89.87, 27),
  HOG_Class_HistoryofMagic_PatrolProf: loc(345612.41, -464067.16, -85700, 'HOG_NorthHall', 345612.41, -464067.16, -85612.97, 824.7, 793.9, 89.87, 27),
  HOG_Class_HistoryofMagicEntrance: loc(346489.91, -465404.56, -85697, 'HOG_NorthHall', 346489.97, -465404.59, -85489.38, 442.17, 538.7, 217.36, 27),
  HOG_Class_MagicalCreatures: loc(368550.38, -480161.53, -87279.59, 'HOG_Class_Beasts', 368550.53, -480161.53, -87279.59, 32, 32, 32, -63),
  HOG_Class_MuggleStudies: loc(348672.81, -464962.81, -87500, 'HOG_NorthHall', 348672.81, -464962.97, -87406.16, 723.83, 738.54, 100.13, -63),
  HOG_Class_Music: loc(346989.03, -467854.5, -84300, 'HOG_BellTowers', 347167.34, -467763.91, -83900, 709.98, 690.54, 403.21, 27),
  HOG_Class_Potions: loc(357404.28, -462495.94, -85650, '', 357404.28, -462495.94, -85543.96, 418.85, 1014.06, 183.66, -63),
  HOG_Class_PotionsPatrol: loc(357164.25, -462625.88, -85650, 'HOG_Class_Potions', 357474.25, -462445.88, -85543.96, 332.47, 1031.07, 131.51, -63),
  HOG_Class_PotionsPatrolProf: loc(358087.62, -462191.09, -85650, 'HOG_Class_Potions', 358227.81, -462052, -85543.96, 269.51, 620.49, 110.54, -63),
  HOG_Class_Transfiguration: loc(346360.06, -460631.31, -85798.32, 'HOG_WestHall', 346360, -460631.47, -85640.28, 956.98, 501.03, 164.21, -63),
  HOG_Class_Transfiguration_Patrol_Prof: loc(346117.81, -460529.16, -85798.32, 'HOG_WestHall', 346117.81, -460529.16, -85640.28, 1156.98, 671.03, 164.21, -63),
  HOG_Gryffindor_CommonRoom: loc(356266.25, -450406.12, -80796.53, 'HOG_GryffindorTower', 356019.81, -450789.97, -80571.95, 2057.59, 1427.25, 229.08, -63),
  HOG_Hufflepuff_CommonRoom: loc(364171.72, -449072.06, -83794.81, 'HOG_HufflepuffBasement', 364124.44, -448928.09, -83636.57, 2036.83, 1191.84, 570.65, -72.14),
  HOG_Ravenclaw_CommonRoom: loc(356963.34, -457631.38, -78100, 'HOG_RavenclawTower', 357224.94, -456902.69, -77193.27, 1673.07, 2493.44, 1004.99, 161.53),
  HOG_Slytherin_CommonRoom: loc(360037.44, -456090.25, -86300, 'HOG_SlytherinDungeonEntry', 360037.44, -456090.25, -85575.38, 1104, 3871.58, 923.3, -10),
};

/** Case-insensitive lookup, so /place use charms hog_class_charms works. */
export function findGameLocation(id: string): [string, GameLocation] | undefined {
  const key = Object.keys(HOGWARTS_LOCATIONS).find((k) => k.toLowerCase() === id.toLowerCase());
  return key ? [key, HOGWARTS_LOCATIONS[key]!] : undefined;
}
