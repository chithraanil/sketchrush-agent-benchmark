import crypto from 'node:crypto';

const TECH_WORDS = Object.freeze([
  'ROBOT', 'CLOUD', 'CHIP', 'ROCKET', 'LAPTOP', 'CAMERA', 'DRONE', 'SERVER', 'RADAR', 'BATTERY',
  'SATELLITE', 'KEYBOARD', 'HEADPHONES', 'SMARTPHONE', 'MICROPHONE', 'ANTENNA', 'MAGNET', 'LASER', 'JOYSTICK', 'SCANNER',
  'FIREWALL', 'DATABASE', 'WIFI', 'BLUETOOTH', 'SMARTWATCH', 'VR HEADSET', 'PRINTER', 'PROJECTOR', 'ROUTER', 'USB DRIVE',
  'SOLAR PANEL', 'WIND TURBINE', 'SUBMARINE', 'SPACESHIP', 'ASTRONAUT', 'TELESCOPE', 'MICROSCOPE', 'CIRCUIT', 'HOLOGRAM', 'CABLE',
  'SPEAKER', 'WEBCAM', 'MOUSE', 'MONITOR', 'TABLET', 'CHARGER', 'GAMEPAD', 'COMPASS', 'RADAR DISH', 'BARCODE',
  'QR CODE', 'PASSWORD', 'PADLOCK', 'BUG', 'ROCKET SHIP', 'SELF DRIVING CAR', 'AI BRAIN', 'CHATBOT', 'CODE', 'PIXEL',
]);

const EVERYDAY_WORDS = Object.freeze([
  'UMBRELLA', 'BICYCLE', 'PENGUIN', 'GUITAR', 'VOLCANO', 'ELEPHANT', 'LIGHTHOUSE', 'CACTUS', 'TELESCOPE', 'BACKPACK',
  'PIZZA', 'SANDWICH', 'ICE CREAM', 'DONUT', 'WATERMELON', 'PINEAPPLE', 'AVOCADO', 'CUPCAKE', 'POPCORN', 'PRETZEL',
  'OCTOPUS', 'GIRAFFE', 'KANGAROO', 'FLAMINGO', 'DOLPHIN', 'BUTTERFLY', 'HEDGEHOG', 'TURTLE', 'OWL', 'SHARK',
  'SNOWMAN', 'RAINBOW', 'TORNADO', 'CAMPFIRE', 'WATERFALL', 'ISLAND', 'CASTLE', 'PYRAMID', 'TREEHOUSE', 'IGLOO',
  'SKATEBOARD', 'HOT AIR BALLOON', 'SAILBOAT', 'HELICOPTER', 'TRAIN', 'AMBULANCE', 'FIRE TRUCK', 'SUBMARINE', 'SCOOTER', 'PARACHUTE',
  'TOOTHBRUSH', 'ALARM CLOCK', 'SUNGLASSES', 'SCISSORS', 'HAMMER', 'LADDER', 'ANCHOR', 'CROWN', 'TROPHY', 'HOURGLASS',
  'VIOLIN', 'DRUM', 'CAMERA', 'KITE', 'BALLOON',
]);

const INDIA_WORDS = Object.freeze([
  'RICKSHAW', 'PEACOCK', 'MANGO', 'CRICKET', 'LOTUS', 'FILTER COFFEE', 'TEMPLE', 'MONSOON', 'TIGER', 'METRO',
  'MASALA DOSA', 'IDLI', 'SAMOSA', 'BIRYANI', 'JALEBI', 'CHAI', 'PANI PURI', 'COCONUT', 'BANANA LEAF', 'GULAB JAMUN',
  'TAJ MAHAL', 'INDIA GATE', 'CHARMINAR', 'VIDHANA SOUDHA', 'LALBAGH', 'CUBBON PARK', 'BANYAN TREE', 'HOUSEBOAT', 'HIMALAYAS', 'GANGES',
  'DIYA', 'RANGOLI', 'FIRECRACKER', 'HOLI', 'KITE', 'DHOL', 'TABLA', 'SITAR', 'FLUTE', 'GARLAND',
  'ELEPHANT', 'COBRA', 'MONKEY', 'CAMEL', 'BULLOCK CART', 'TRACTOR', 'SCOOTER', 'TRAFFIC JAM', 'FLYOVER', 'STREET LAMP',
  'SAREE', 'TURBAN', 'BANGLES', 'UMBRELLA', 'TUK TUK', 'CRICKET BAT', 'WICKET', 'CHESS', 'CARROM', 'KABADDI',
]);

const MIXED_WORDS = Object.freeze(
  Array.from(new Set([...EVERYDAY_WORDS, ...INDIA_WORDS, ...TECH_WORDS])),
);

export const WORD_PACKS = Object.freeze({
  mixed: Object.freeze({
    label: 'All Packs Mixed (180+ words)',
    words: MIXED_WORDS,
  }),
  everyday: Object.freeze({
    label: 'Everyday Objects & Animals',
    words: EVERYDAY_WORDS,
  }),
  india: Object.freeze({
    label: 'India & Bengaluru',
    words: INDIA_WORDS,
  }),
  tech: Object.freeze({
    label: 'Tech & AI',
    words: TECH_WORDS,
  }),
});

/** @type {Map<string, string[]>} Per-pack shuffled non-repeating shoe */
const packShoes = new Map();

function shuffleCopy(list, rng = (max) => crypto.randomInt(max)) {
  const arr = Array.from(list);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.max(0, Math.min(i, rng(i + 1))));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Deals a fresh shuffled deck for a room while avoiding words recently dealt
 * to other rooms from the same pack until the full pack has been cycled.
 */
export function dealPackWords(packId, countHint = 30, rng = (max) => crypto.randomInt(max)) {
  const pack = getPack(packId);
  if (!pack) return [];
  const full = pack.words;
  let shoe = packShoes.get(packId);
  if (!shoe || shoe.length === 0) {
    shoe = shuffleCopy(full, rng);
    packShoes.set(packId, shoe);
  }

  // Pull unseen words from the front of the shoe first
  const take = Math.min(Math.max(countHint, 15), full.length);
  const picked = [];
  const pickedSet = new Set();

  while (picked.length < take && shoe.length > 0) {
    const w = shoe.pop();
    if (!pickedSet.has(w)) {
      picked.push(w);
      pickedSet.add(w);
    }
  }

  // If the shoe ran out mid-deal, refill with a fresh shuffle of remaining words
  if (picked.length < take) {
    const fresh = shuffleCopy(full, rng);
    const nextShoe = [];
    for (const w of fresh) {
      if (picked.length < take && !pickedSet.has(w)) {
        picked.push(w);
        pickedSet.add(w);
      } else {
        nextShoe.push(w);
      }
    }
    packShoes.set(packId, nextShoe);
  }

  // Append the rest of the pack (shuffled) so long Play Again streaks never repeat early
  const rest = shuffleCopy(
    full.filter((w) => !pickedSet.has(w)),
    rng,
  );
  return [...picked, ...rest];
}

/**
 * Returns public metadata for all word packs (id and label only — NEVER words).
 */
export function listPacks() {
  return Object.entries(WORD_PACKS).map(([id, pack]) => ({
    id,
    label: pack.label,
  }));
}

export function getPack(packId) {
  if (typeof packId !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(WORD_PACKS, packId)) return null;
  return WORD_PACKS[packId];
}
