[MK8_P1_AI_Cave]
moduleMatches = rpx
.origin = codecave

_p1_enable_ai:
bne _back
mr r3, r31
bl 0x021c2cac
_back:
b 0x021c0bf8

[MK8_P1_AI_Hook]
moduleMatches = rpx

0x021c0bf4 = b _p1_enable_ai
