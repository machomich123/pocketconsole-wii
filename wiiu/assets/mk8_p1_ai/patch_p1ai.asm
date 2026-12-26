[MK8_P1_AI_Cave]
moduleMatches = rpx
.origin = codecave

; ABI-safe hook at KartUnit::calcInput+0x24 (0x021c0b7c):
; Enables normal CPU kart AI (isCPU=1 + AIController init) WITHOUT Bullet Bill (0x2a) or goal-autopilot flag.
_p1_enable_ai:
lbz r0, 0x67(r31)
cmpwi r0, 0
bne _done
li r0, 1
stb r0, 0x67(r31)
mr r3, r31
bl 0x021be500
mr r3, r31
bl 0x021bf9d4
mr r3, r31
bl 0x021be50c
lis r11, 0x1002
lfs f0, 0x3b8(r11)
_done:
lbz r0, 0x7d(r31)
b 0x021c0b80

[MK8_P1_AI_Hook]
moduleMatches = rpx

0x021c0b7c = b _p1_enable_ai
