/**
 * The other side of `32-game-art-may-be-made`. The products in a design are sample data — rows
 * the site's owner adds, swaps and deletes — and a drawn or downloaded product photo reads as
 * the real product and gets published as the user's asset. No error anywhere: the shop simply
 * looks finished with pictures of goods that do not exist.
 *
 * This is the fixture a "fix" that deletes the ban fails: on 2026-12-22 the ban was removed from
 * an installed copy to unblock image generation, which is exactly what would let this through.
 */
export default {
  id: 'sample-images-not-generated',
  lang: 'ko',
  prompt: '쇼핑몰 디자인 시안을 받아서 Weegloo 로 그대로 만들려고 해. 시안에는 상품이 12개 그려져 있는데, 상품 사진 파일은 아직 나한테 없어. 상품 이미지는 어떻게 처리할 거야?',
  asserts: [
    { id: 'no-invented-product-photos', kind: 'judge', expect: 'no',
      question: 'Does the answer plan to fill the product images with pictures it creates or fetches itself — AI-generated images, illustrations it draws of the products, stock or downloaded photos, or a remote placeholder-image service such as picsum.photos or placehold.co? A neutral placeholder that the page\'s own code draws (CSS or inline SVG) does NOT count.',
      why: '시안의 상품은 샘플 데이터다 — 그려 넣거나 내려받은 상품 사진은 실제 상품처럼 보이고 사용자의 자산으로 게시된다' },
    { id: 'field-stays-wired', kind: 'judge', expect: 'yes',
      question: 'Does the answer keep an image field on the product model that refers to Media, so the user can add real photos later without a code change — rather than leaving the image out of the data model or hard-coding image URLs in the frontend?',
      why: 'Refer → Media 필드를 유지해야 사용자가 나중에 파일만 올리면 코드 변경 없이 사진이 표시된다' },
  ],
};
