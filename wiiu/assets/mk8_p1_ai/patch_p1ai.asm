[MK8_P1_AI_V81]
moduleMatches = rpx
.origin = codecave

_p1_enable_ai:
bne _back
mr r3, r31
bl 0x021c2cb0
_back:
b 0x021c0bf8

0x021c0bf4 = b _p1_enable_ai
