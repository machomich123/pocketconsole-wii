[MK8_P1_AI_V81]
moduleMatches = rpx
.origin = codecave

_p1_enable_ai:
mr r3, r31
bl 0x021c2cb0
b 0x021c0bf8

0x021c0bf4 = beq _p1_enable_ai
