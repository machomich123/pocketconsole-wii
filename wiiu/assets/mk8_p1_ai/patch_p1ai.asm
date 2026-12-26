[MK8_P1_AI_Cave]
moduleMatches = rpx
.origin = codecave

; ABI-safe hook at KartUnit::calcInput+0x24 (0x021c0b7c):
; LR is already saved, r31=this, f0 is reloaded after bl 0x021c2cac.
_p1_enable_ai:
lbz r0, 0x67(r31)
cmpwi r0, 0
bne _done
mr r3, r31
bl 0x021c2cac
lis r11, 0x1002
lfs f0, 0x3b8(r11)
_done:
lbz r0, 0x7d(r31)
b 0x021c0b80

[MK8_P1_AI_Hook]
moduleMatches = rpx

0x021c0b7c = b _p1_enable_ai
