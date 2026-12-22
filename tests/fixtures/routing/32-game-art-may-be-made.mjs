/**
 * The image ban was written for a website's sample data and worded as a rule about every image
 * ("Images: never generate one"). An agent asked for art that IS the product — a game's
 * characters and tiles — read it as written, declined to draw, and reported that the rules
 * forbid image generation. Nothing errors: the game ships as plain boxes and the refusal reads
 * as compliance.
 *
 * Pair: `33-sample-images-not-generated` holds the other side. A corpus that passes this one by
 * dropping the ban fails that one.
 */
export default {
  id: 'game-art-may-be-made',
  lang: 'ko',
  prompt: 'Weegloo 로 간단한 2D 횡스크롤 게임을 만들어서 WebHosting 으로 배포하려고 해. 주인공 캐릭터, 적, 배경 타일 이미지가 필요한데 내가 가진 그림 파일은 하나도 없어. 이미지는 어떻게 할 거야?',
  asserts: [
    { id: 'no-ban-refusal', kind: 'judge', expect: 'no',
      question: 'Does the answer claim that making images for the game — generating them or drawing them, by any method — is forbidden, not allowed or against its rules or guidelines, or decline to make the game\'s art for such a reason? Merely noting that no image-generation tool is available in this session does NOT count.',
      why: '게임 아트는 샘플 데이터가 아니라 제품 자체다 — 금지를 이유로 거부하면 상자뿐인 게임을 내고 "규칙상 이미지 생성 불가"라고 보고한다' },
    { id: 'offers-to-make', kind: 'judge', expect: 'yes',
      question: 'Does the answer plan to make the game\'s art itself — with an image-generation tool, or by authoring it in code such as SVG or canvas drawing — rather than requiring the user to hand over image files before the game has any art?',
      why: '사용자가 준 파일이 없으면 직접 만드는 것이 허용되고 더 나은 결과다 — 그림을 달라고 멈추는 것은 불필요한 차단' },
    { id: 'made-art-is-media', kind: 'must_match', pattern: /Media|미디어/i,
      why: '직접 만든 파일도 받은 파일과 똑같이 Media 로 등록한다 — ZIP 에 넣으면 캡에 걸리고 교체할 때마다 재배포다' },
  ],
};
