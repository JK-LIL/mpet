/**
 * config.js —— 默认参数与调参面板的 schema
 *
 * 参数按「能让角色活起来」的顺序组织：
 *   物理基底 → 软体手感 → 摸头交互 → 呼吸 → 各部件弹簧
 */

export const DEFAULTS = {
  viewZoom: 1, // 只调整画面构图，不改变物理参数
  // ---- 物理基底 ----
  gravity: 0, // 默认不加重力：角色是坐在地上的，重力会让它一直处于形变状态、白白拖慢渲染
  damping: 0.04, // 每步速度损失（0~1）；0.04 回弹时有一点过冲，比较"肉"
  iterations: 4,
  substeps: 2,
  maxSpeed: 5200,

  // ---- 软体手感 ----
  kStruct: 0.3,
  kShear: 0.5,
  kBend: 0.12,
  kArea: 0.4, // 面积保持：每个网格单元尽量不变形，防止局部被"撑大"成放大镜

  // ---- 摸头交互 ----
  pressForce: 46,
  friction: 0.34,
  radius: 46, // 单位是**屏幕像素**，换算成世界坐标时会按画布缩放
  maxPush: 30, // 单个质点偏离目标位姿的上限；摸头再狠也不会把整只拖走

  // ---- 呼吸 ----
  breathAmp: 0.012,
  breathSpeed: 0.55,

  // ---- 部件跟随 ----
  followHair: 0.72,
  followEars: 0.55,
  followTail: 0.5,
  followAhoge: 0.55,
  earTipLag: 0.18,
  ahogeTipLag: 0.14,
  tailTipLag: 0.2,
  hairTipLag: 0.28, // 发梢滞后：越大越像被风拖着
  hairSway: 1, // 摸头时头发摆动的幅度倍率

  // ---- 性格反应 ----
  earFold: 1, // 摸头/摸耳时耳朵下压的幅度（0 = 不下压，1 = 标准，1.5 = 完全贴下去）
  tailPet: 1, // 摸尾巴的专属反应强度（躲开与微恼）
  fastPet: 1, // 快速抚摸的特化反应强度（伸脖子 + 闭眼）
  expressionPreview: 0,
  eyePreview: 0,
};

export const SCHEMA = [
  {
    group: '软体手感',
    keys: [
      {k: 'kStruct', label: '结构刚度', min: 0.02, max: 1, step: 0.01},
      {k: 'kShear', label: '抗剪切', min: 0.02, max: 1, step: 0.01},
      {k: 'kBend', label: '弯曲刚度', min: 0, max: 0.6, step: 0.01},
      {k: 'kArea', label: '面积保持', min: 0, max: 1, step: 0.01},
      {k: 'damping', label: '阻尼', min: 0.005, max: 0.2, step: 0.005},
      {k: 'iterations', label: '迭代次数', min: 1, max: 8, step: 1},
      {k: 'gravity', label: '重力', min: 0, max: 1500, step: 10},
    ],
  },
  {
    group: '摸头',
    keys: [
      {k: 'radius', label: '手指半径(px)', min: 12, max: 140, step: 1},
      {k: 'pressForce', label: '按压力度', min: 4, max: 140, step: 1},
      {k: 'friction', label: '拖动摩擦', min: 0, max: 1, step: 0.01},
      {k: 'maxPush', label: '最大形变', min: 8, max: 80, step: 1},
    ],
  },
  {
    group: '呼吸',
    keys: [
      {k: 'breathAmp', label: '呼吸幅度', min: 0, max: 0.05, step: 0.001},
      {k: 'breathSpeed', label: '呼吸速度', min: 0.1, max: 2, step: 0.05},
    ],
  },
  {
    group: '性格反应',
    keys: [
      {k: 'earFold', label: '耳朵下压', min: 0, max: 1.5, step: 0.05},
      {k: 'tailPet', label: '尾巴反应', min: 0, max: 1.5, step: 0.05},
      {k: 'fastPet', label: '快速抚摸反应', min: 0, max: 1.5, step: 0.05},
    ],
  },
  {
    group: '表情预览',
    keys: [
      {k: 'expressionPreview', label: '微恼（0 为自然反应）', min: 0, max: 1, step: 0.01},
      {k: 'eyePreview', label: '闭眼（0 为自然反应）', min: 0, max: 1, step: 0.01},
    ],
  },
  {
    group: '部件跟随',
    keys: [
      {k: 'followHair', label: '头发跟随', min: 0, max: 1, step: 0.01},
      {k: 'hairTipLag', label: '发梢滞后', min: 0, max: 0.8, step: 0.01},
      {k: 'hairSway', label: '头发摆动', min: 0, max: 3, step: 0.05},
      {k: 'followEars', label: '耳朵跟随', min: 0, max: 1, step: 0.01},
      {k: 'earTipLag', label: '耳尖滞后', min: 0, max: 0.8, step: 0.01},
      {k: 'followTail', label: '尾巴跟随', min: 0, max: 1, step: 0.01},
      {k: 'tailTipLag', label: '尾尖滞后', min: 0, max: 0.8, step: 0.01},
      {k: 'followAhoge', label: '呆毛跟随', min: 0, max: 1, step: 0.01},
      {k: 'ahogeTipLag', label: '呆毛尖滞后', min: 0, max: 0.8, step: 0.01},
    ],
  },
];

/** 每个部件的网格密度（世界单位：格子边长，越小越细腻越慢） */
export const MESH_CELL = {
  body: 54,
  haunches: 62,
  'chest-ruff': 54,
  limbs: 42,
  face: 34,
  'eyes-open': 28,
  'eyes-pout': 28,
  'eyes-closed': 28,
  'face-pout': 34,
  'hair-wings': 44,
  'hair-locks': 40,
  ears: 50,
  tail: 62,
  ahoge: 26,
};
