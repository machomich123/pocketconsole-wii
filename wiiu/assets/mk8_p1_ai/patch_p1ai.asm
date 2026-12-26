[MK8_P1_AI_Cave]
moduleMatches = rpx
.origin = codecave

; ABI-safe hook at KartUnit::calcInput+0x24 (0x021c0b7c):
; Calls Nintendo's real KartDirector::changeToCPU(director, kartIdx, 0) at 0x0218f95c!
; Starts AIController::startCPU (0x02032424) for normal CPU kart driving — ZERO Bullet Bill!
_p1_enable_ai:
lbz r0, 0x66(r31)
cmpwi r0, 0
bne _done
lis r3, 0x1019
lwz r3, -0x7ac8(r3)
cmpwi r3, 0
beq _done
lwz r12, 0x70(r3)
cmpwi r12, 0
beq _done
lwz r4, 0x50(r31)
li r5, 0
bl 0x0218f95c
lis r11, 0x1002
lfs f0, 0x3b8(r11)
_done:
lbz r0, 0x7d(r31)
b 0x021c0b80

[MK8_P1_AI_Hook]
moduleMatches = rpx

0x021c0b7c = b _p1_enable_ai
