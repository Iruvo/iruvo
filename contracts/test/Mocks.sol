// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test doubles only. Never deployed.

contract MockUSDG {
    string public name = "Global Dollar";
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => mapping(bytes32 => bool)) public authorizationState;

    bytes32 private constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    function mint(address to, uint256 amt) external { balanceOf[to] += amt; }

    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a; balanceOf[to] += a; return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[f][msg.sender];
        if (al != type(uint256).max) allowance[f][msg.sender] = al - a;
        balanceOf[f] -= a; balanceOf[to] += a; return true;
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256(bytes(name)), keccak256("1"), block.chainid, address(this)
        ));
    }

    function receiveWithAuthorization(
        address from, address to, uint256 value, uint256 validAfter, uint256 validBefore,
        bytes32 nonce, uint8 v, bytes32 r, bytes32 s
    ) external {
        require(to == msg.sender, "caller must be payee");
        require(block.timestamp > validAfter && block.timestamp < validBefore, "auth window");
        require(!authorizationState[from][nonce], "auth used");
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(),
            keccak256(abi.encode(RECEIVE_TYPEHASH, from, to, value, validAfter, validBefore, nonce))));
        require(ecrecover(digest, v, r, s) == from, "bad auth sig");
        authorizationState[from][nonce] = true;
        balanceOf[from] -= value; balanceOf[to] += value;
    }
}

contract MockIdentity {
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => address) public agentWallet;
    uint256 public next = 1;

    function register(address owner_) external returns (uint256 id) { id = next++; ownerOf[id] = owner_; }
    function setWallet(uint256 id, address w) external { agentWallet[id] = w; }
    function isAuthorizedOrOwner(address spender, uint256 id) external view returns (bool) { return ownerOf[id] == spender; }
    function getAgentWallet(uint256 id) external view returns (address) { return agentWallet[id]; }
}

contract MockReputation {
    struct Fb { uint256 agentId; int128 value; string tag1; string tag2; string uri; bytes32 hash_; address from; }
    Fb[] public feedback;
    uint8 public mode; // 0 ok, 1 revert, 2 burn all gas

    function setMode(uint8 m) external { mode = m; }
    function count() external view returns (uint256) { return feedback.length; }

    function giveFeedback(
        uint256 agentId, int128 value, uint8, string calldata tag1, string calldata tag2,
        string calldata, string calldata uri, bytes32 hash_
    ) external {
        if (mode == 1) revert("registry down");
        if (mode == 2) { while (true) {} }
        feedback.push(Fb(agentId, value, tag1, tag2, uri, hash_, msg.sender));
    }
}

/// Minimal ERC-1271 smart wallet owned by `owner`.
contract MockWallet {
    address public owner;
    constructor(address o) { owner = o; }
    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        if (sig.length != 65) return 0xffffffff;
        bytes32 r = bytes32(sig[0:32]); bytes32 s = bytes32(sig[32:64]); uint8 v = uint8(sig[64]);
        return ecrecover(hash, v, r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

