// CCIP extraArgs encoders (verified against @chainlink/contracts-ccip 2.0.0 ExtraArgsCodec.sol / Client.sol).
const hex = (n, bytes) => BigInt(n).toString(16).padStart(bytes * 2, "0");
// GenericExtraArgsV3 "basic": abi.encodePacked(0xa69dd4aa, uint32 gasLimit, bytes4 finality, bytes7(0))
const v3Basic = (gasLimit, finality = "0x00000000") => "0xa69dd4aa" + hex(gasLimit, 4) + finality.replace(/^0x/, "").padStart(8, "0") + "00".repeat(7);
// GenericExtraArgsV2: tag 0x181dcf10 + abi.encode(uint256 gasLimit, bool allowOutOfOrderExecution)
const v2 = (gasLimit, ooo = false) => "0x181dcf10" + hex(gasLimit, 32) + hex(ooo ? 1 : 0, 32);
module.exports = { v3Basic, v2 };
