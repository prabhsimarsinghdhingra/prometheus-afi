// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PrismRegistry
/// @notice Permissionless registry of PRISM instrument specifications (content-hash identity) plus
///         per-attester quality attestations (data-verified / security-reviewed). No admin, no gatekeeping:
///         consumers decide which attesters they trust.
contract PrismRegistry {
    enum Level { Unverified, DataVerified, SecurityReviewed }

    struct Entry {
        address creator;
        uint64 createdAt;
        string uri; // where the canonical JSON lives (ipfs://, https://, ar://)
    }

    mapping(bytes32 => Entry) private _entries;
    mapping(bytes32 => mapping(address => Level)) public attestations;

    event SpecRegistered(bytes32 indexed specHash, address indexed creator, string uri);
    event SpecAttested(bytes32 indexed specHash, address indexed attester, Level level);

    error AlreadyRegistered();
    error UnknownSpec();

    function register(bytes32 specHash, string calldata uri) external {
        if (specHash == bytes32(0) || _entries[specHash].createdAt != 0) revert AlreadyRegistered();
        _entries[specHash] = Entry(msg.sender, uint64(block.timestamp), uri);
        emit SpecRegistered(specHash, msg.sender, uri);
    }

    function exists(bytes32 specHash) public view returns (bool) {
        return _entries[specHash].createdAt != 0;
    }

    function entry(bytes32 specHash) external view returns (Entry memory) {
        return _entries[specHash];
    }

    function attest(bytes32 specHash, Level level) external {
        if (!exists(specHash)) revert UnknownSpec();
        attestations[specHash][msg.sender] = level;
        emit SpecAttested(specHash, msg.sender, level);
    }
}
