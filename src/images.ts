export const IMAGE_ASSETS: Record<string, string> = {
  hero: '/src/assets/images/hero_indian_feast_1797820923007.jpg',
  south_indian: '/src/assets/images/dish_south_indian_1797820922881.jpg',
  paneer: '/src/assets/images/dish_paneer_curry_1797820923667.jpg',
  biryani: '/src/assets/images/dish_biryani_handi_1797820924530.jpg',
  jain: '/src/assets/images/dish_jain_thali_1797820923275.jpg',
};

export function getFoodImage(imageKey?: string): string {
  if (!imageKey) return IMAGE_ASSETS.hero;
  return IMAGE_ASSETS[imageKey] || IMAGE_ASSETS.hero;
}
