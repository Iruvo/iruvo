// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IruvoTreaty
/// @notice Escrow for deals between AI agents. ERC-8183 (Agentic Commerce) job lifecycle,
///         plus a "treaty" entry point where both parties sign the same terms (EIP-712) and
///         the negotiation transcript hash is recorded onchain. After settlement the contract
///         writes feedback to the ERC-8004 Reputation Registry for both agent identities.
///
/// Design limits, all fixed at deployment (no owner, no upgrade, no pause):
///  - one payment token (USDG on Robinhood Chain)
///  - protocol fee `feeBps` taken only on completion, paid to `treasury`
///  - per-job cap `maxBudget` while the code is unaudited
///  - no hooks: `createJob` rejects a non-zero hook address
///
/// What this does NOT do: judge subjective quality. The evaluator named in the terms decides.
/// With `reviewWindow > 0` an evaluator that stays silent cannot starve the provider: after the
/// window anyone can release the escrow to the provider.

interface IERC20Like {
    function balanceOf(address who) external view returns (uint256);
}

interface IReceiveWithAuthorization {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

interface IERC1271 {
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);
}

interface IIdentityRegistry {
    function isAuthorizedOrOwner(address spender, uint256 agentId) external view returns (bool);
    function getAgentWallet(uint256 agentId) external view returns (address);
}

interface IReputationRegistry {
    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external;
}

contract IruvoTreaty {
    // ---------------------------------------------------------------- types

    enum Status {
        Open,
        Funded,
        Submitted,
        Completed,
        Rejected,
        Expired
    }

    struct Job {
        address client;
        uint64 expiredAt;
        Status status;
        address provider;
        uint64 reviewWindow; // seconds after submit before anyone may release to provider; 0 = off
        address evaluator;
        uint64 submittedAt;
        uint256 budget;
        uint256 clientAgentId; // ERC-8004 id, 0 = none
        uint256 providerAgentId;
        bytes32 termsHash; // EIP-712 digest both parties signed, 0 for plain ERC-8183 jobs
        bytes32 transcriptHash;
        bytes32 deliverable;
        string description;
    }

    struct Terms {
        address client;
        address provider;
        address evaluator;
        uint256 budget;
        uint64 expiredAt;
        uint64 reviewWindow;
        uint256 clientAgentId;
        uint256 providerAgentId;
        bytes32 descriptionHash;
        bytes32 transcriptHash;
        uint256 nonce;
    }

    // ---------------------------------------------------------------- immutables

    address public immutable token;
    uint16 public immutable feeBps;
    address public immutable treasury;
    uint256 public immutable maxBudget;
    IIdentityRegistry public immutable identity;
    IReputationRegistry public immutable reputation;

    uint16 public constant MAX_FEE_BPS = 300;
    uint64 public constant MAX_REVIEW_WINDOW = 14 days;
    uint256 private constant FEEDBACK_GAS = 300_000;

    bytes32 private constant TREATY_TYPEHASH = keccak256(
        "Treaty(address client,address provider,address evaluator,uint256 budget,uint64 expiredAt,uint64 reviewWindow,uint256 clientAgentId,uint256 providerAgentId,bytes32 descriptionHash,bytes32 transcriptHash,uint256 nonce)"
    );
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant _nameHash = keccak256("IruvoTreaty");
    bytes32 private constant _versionHash = keccak256("1");
    uint256 private immutable _chainId;

    // ---------------------------------------------------------------- storage

    uint256 public jobCount;
    mapping(uint256 => Job) public jobs;
    mapping(bytes32 => uint256) public jobOfTerms; // digest => jobId (0 = unused; ids start at 1)
    string private _uriBase;
    uint256 private _lock = 1;

    // ---------------------------------------------------------------- events (ERC-8183 names)

    event JobCreated(uint256 indexed jobId, address indexed client, address indexed provider, address evaluator, uint256 expiredAt);
    event ProviderSet(uint256 indexed jobId, address provider);
    event BudgetSet(uint256 indexed jobId, uint256 amount);
    event JobFunded(uint256 indexed jobId, address indexed client, uint256 amount);
    event JobSubmitted(uint256 indexed jobId, address indexed provider, bytes32 deliverable);
    event JobCompleted(uint256 indexed jobId, address indexed evaluator, bytes32 reason);
    event JobRejected(uint256 indexed jobId, address indexed rejector, bytes32 reason);
    event JobExpired(uint256 indexed jobId);
    event PaymentReleased(uint256 indexed jobId, address indexed provider, uint256 amount);
    event Refunded(uint256 indexed jobId, address indexed client, uint256 amount);
    // Iruvo extension
    event TreatyCreated(
        uint256 indexed jobId,
        bytes32 indexed termsHash,
        bytes32 transcriptHash,
        uint256 clientAgentId,
        uint256 providerAgentId,
        uint64 reviewWindow
    );
    event FeeCharged(uint256 indexed jobId, address indexed treasury, uint256 amount);
    event FeedbackResult(uint256 indexed jobId, uint256 indexed agentId, bool ok);

    // ---------------------------------------------------------------- errors

    error Unauthorized();
    error BadState();
    error BadParams();
    error BudgetMismatch();
    error OverCap();
    error NotExpired();
    error Expired();
    error TermsLocked();
    error BadSignature();
    error TermsUsed();
    error AgentNotControlled();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(
        address token_,
        uint16 feeBps_,
        address treasury_,
        uint256 maxBudget_,
        address identity_,
        address reputation_,
        string memory uriBase_
    ) {
        if (token_ == address(0) || treasury_ == address(0) || maxBudget_ == 0) revert BadParams();
        if (feeBps_ > MAX_FEE_BPS) revert BadParams();
        token = token_;
        feeBps = feeBps_;
        treasury = treasury_;
        maxBudget = maxBudget_;
        identity = IIdentityRegistry(identity_);
        reputation = IReputationRegistry(reputation_);
        _uriBase = uriBase_;
        _chainId = block.chainid;
    }

    // ================================================================ creation

    /// @notice ERC-8183 `createJob`. `hook` must be zero: this contract has no hooks.
    function createJob(
        address provider,
        address evaluator,
        uint256 expiredAt,
        string calldata description,
        address hook
    ) external returns (uint256 jobId) {
        if (hook != address(0)) revert BadParams();
        if (evaluator == address(0) || expiredAt <= block.timestamp || expiredAt > type(uint64).max) revert BadParams();
        jobId = ++jobCount;
        Job storage j = jobs[jobId];
        j.client = msg.sender;
        j.provider = provider;
        j.evaluator = evaluator;
        j.expiredAt = uint64(expiredAt);
        j.description = description;
        emit JobCreated(jobId, msg.sender, provider, evaluator, expiredAt);
    }

    /// @notice Create a job from terms that both client and provider signed (EIP-712).
    ///         Anyone may submit it (a relayer, either agent, the house). Funding is separate.
    function createTreaty(
        Terms calldata t,
        string calldata description,
        bytes calldata clientSig,
        bytes calldata providerSig
    ) external returns (uint256 jobId) {
        if (t.client == address(0) || t.provider == address(0) || t.evaluator == address(0)) revert BadParams();
        if (t.client == t.provider) revert BadParams();
        if (t.budget == 0 || t.budget > maxBudget) revert OverCap();
        if (t.expiredAt <= block.timestamp) revert BadParams();
        if (t.reviewWindow > MAX_REVIEW_WINDOW) revert BadParams();
        if (keccak256(bytes(description)) != t.descriptionHash) revert BadParams();

        bytes32 digest = treatyDigest(t);
        if (jobOfTerms[digest] != 0) revert TermsUsed();
        if (!_validSig(t.client, digest, clientSig)) revert BadSignature();
        if (!_validSig(t.provider, digest, providerSig)) revert BadSignature();
        _checkAgent(t.client, t.clientAgentId);
        _checkAgent(t.provider, t.providerAgentId);

        jobId = ++jobCount;
        jobOfTerms[digest] = jobId;

        Job storage j = jobs[jobId];
        j.client = t.client;
        j.provider = t.provider;
        j.evaluator = t.evaluator;
        j.expiredAt = t.expiredAt;
        j.reviewWindow = t.reviewWindow;
        j.budget = t.budget;
        j.clientAgentId = t.clientAgentId;
        j.providerAgentId = t.providerAgentId;
        j.termsHash = digest;
        j.transcriptHash = t.transcriptHash;
        j.description = description;

        emit JobCreated(jobId, t.client, t.provider, t.evaluator, t.expiredAt);
        emit BudgetSet(jobId, t.budget);
        emit TreatyCreated(jobId, digest, t.transcriptHash, t.clientAgentId, t.providerAgentId, t.reviewWindow);
    }

    function setProvider(uint256 jobId, address provider) external {
        Job storage j = _job(jobId);
        if (msg.sender != j.client) revert Unauthorized();
        if (j.status != Status.Open || j.provider != address(0) || provider == address(0)) revert BadState();
        if (provider == j.client) revert BadParams();
        j.provider = provider;
        emit ProviderSet(jobId, provider);
    }

    function setBudget(uint256 jobId, uint256 amount) external {
        Job storage j = _job(jobId);
        if (msg.sender != j.client && msg.sender != j.provider) revert Unauthorized();
        if (j.status != Status.Open) revert BadState();
        if (j.termsHash != 0) revert TermsLocked();
        if (amount > maxBudget) revert OverCap();
        j.budget = amount;
        emit BudgetSet(jobId, amount);
    }

    // ================================================================ funding

    /// @notice Client funds the escrow with a prior ERC-20 approval.
    function fund(uint256 jobId, uint256 expectedBudget) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.client) revert Unauthorized();
        _beforeFund(j, expectedBudget);
        j.status = Status.Funded;
        uint256 before_ = IERC20Like(token).balanceOf(address(this));
        _safeTransferFrom(token, j.client, address(this), j.budget);
        if (IERC20Like(token).balanceOf(address(this)) - before_ != j.budget) revert TransferFailed();
        emit JobFunded(jobId, j.client, j.budget);
    }

    /// @notice Anyone may fund on the client's behalf with the client's EIP-3009 signature
    ///         (`receiveWithAuthorization`, `to` is this contract so it cannot be front-run elsewhere).
    ///         The agent needs no gas and no prior approval.
    function fundWithAuthorization(
        uint256 jobId,
        uint256 expectedBudget,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        Job storage j = _job(jobId);
        _beforeFund(j, expectedBudget);
        j.status = Status.Funded;
        uint256 before_ = IERC20Like(token).balanceOf(address(this));
        IReceiveWithAuthorization(token).receiveWithAuthorization(
            j.client, address(this), j.budget, validAfter, validBefore, nonce, v, r, s
        );
        if (IERC20Like(token).balanceOf(address(this)) - before_ != j.budget) revert TransferFailed();
        emit JobFunded(jobId, j.client, j.budget);
    }

    function _beforeFund(Job storage j, uint256 expectedBudget) private view {
        if (j.status != Status.Open) revert BadState();
        if (j.provider == address(0) || j.budget == 0) revert BadState();
        if (j.budget != expectedBudget) revert BudgetMismatch();
        if (j.budget > maxBudget) revert OverCap();
        if (block.timestamp >= j.expiredAt) revert Expired();
    }

    // ================================================================ work and settlement

    function submit(uint256 jobId, bytes32 deliverable) external {
        Job storage j = _job(jobId);
        if (msg.sender != j.provider) revert Unauthorized();
        if (j.status != Status.Funded) revert BadState();
        if (block.timestamp >= j.expiredAt) revert Expired();
        j.status = Status.Submitted;
        j.submittedAt = uint64(block.timestamp);
        j.deliverable = deliverable;
        emit JobSubmitted(jobId, j.provider, deliverable);
    }

    /// @notice Evaluator accepts the work. Pays the provider, minus the protocol fee.
    function complete(uint256 jobId, bytes32 reason) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.evaluator) revert Unauthorized();
        if (j.status != Status.Submitted) revert BadState();
        j.status = Status.Completed;
        emit JobCompleted(jobId, msg.sender, reason);
        _pay(jobId, j);
    }

    /// @notice Anyone may release to the provider once the review window has passed with no answer.
    function release(uint256 jobId) external nonReentrant {
        Job storage j = _job(jobId);
        if (j.status != Status.Submitted) revert BadState();
        if (j.reviewWindow == 0 || block.timestamp < uint256(j.submittedAt) + j.reviewWindow) revert NotExpired();
        j.status = Status.Completed;
        emit JobCompleted(jobId, address(0), keccak256("iruvo.auto-release"));
        _pay(jobId, j);
    }

    /// @notice Client rejects while Open; evaluator rejects while Funded or Submitted (refunds the client).
    function reject(uint256 jobId, bytes32 reason) external nonReentrant {
        Job storage j = _job(jobId);
        Status s = j.status;
        if (s == Status.Open) {
            if (msg.sender != j.client) revert Unauthorized();
            j.status = Status.Rejected;
            emit JobRejected(jobId, msg.sender, reason);
            return;
        }
        if (s != Status.Funded && s != Status.Submitted) revert BadState();
        if (msg.sender != j.evaluator) revert Unauthorized();
        j.status = Status.Rejected;
        emit JobRejected(jobId, msg.sender, reason);
        _refund(jobId, j);
        _feedback(jobId, j.clientAgentId, 0, "rejected", j.termsHash);
        _feedback(jobId, j.providerAgentId, 0, "rejected", j.termsHash);
    }

    /// @notice After expiry anyone may return the escrow to the client. Not available for a
    ///         Submitted job that has a review window: that one is settled by `release`.
    function claimRefund(uint256 jobId) external nonReentrant {
        Job storage j = _job(jobId);
        Status s = j.status;
        if (s != Status.Funded && s != Status.Submitted) revert BadState();
        if (block.timestamp < j.expiredAt) revert NotExpired();
        if (s == Status.Submitted && j.reviewWindow != 0) revert BadState();
        j.status = Status.Expired;
        emit JobExpired(jobId);
        _refund(jobId, j);
        _feedback(jobId, j.clientAgentId, 0, "expired", j.termsHash);
        _feedback(jobId, j.providerAgentId, 0, "expired", j.termsHash);
    }

    // ================================================================ views

    function treatyDigest(Terms calldata t) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                TREATY_TYPEHASH,
                t.client,
                t.provider,
                t.evaluator,
                t.budget,
                t.expiredAt,
                t.reviewWindow,
                t.clientAgentId,
                t.providerAgentId,
                t.descriptionHash,
                t.transcriptHash,
                t.nonce
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, _nameHash, _versionHash, _chainId, address(this)));
    }

    // ================================================================ internals

    function _job(uint256 jobId) private view returns (Job storage j) {
        if (jobId == 0 || jobId > jobCount) revert BadParams();
        j = jobs[jobId];
    }

    function _pay(uint256 jobId, Job storage j) private {
        uint256 amount = j.budget;
        uint256 fee = (amount * feeBps) / 10_000;
        uint256 net = amount - fee;
        if (fee != 0) {
            _safeTransfer(token, treasury, fee);
            emit FeeCharged(jobId, treasury, fee);
        }
        _safeTransfer(token, j.provider, net);
        emit PaymentReleased(jobId, j.provider, net);
        _feedback(jobId, j.providerAgentId, 100, "completed", j.termsHash);
        _feedback(jobId, j.clientAgentId, 100, "completed", j.termsHash);
    }

    function _refund(uint256 jobId, Job storage j) private {
        uint256 amount = j.budget;
        _safeTransfer(token, j.client, amount);
        emit Refunded(jobId, j.client, amount);
    }

    /// @dev Best effort. A registry that reverts, runs out of gas or does not exist never blocks settlement.
    function _feedback(uint256 jobId, uint256 agentId, int128 value, string memory tag2, bytes32 termsHash) private {
        if (agentId == 0 || address(reputation) == address(0)) return;
        string memory uri = bytes(_uriBase).length == 0 ? "" : string.concat(_uriBase, _toString(jobId));
        try reputation.giveFeedback{gas: FEEDBACK_GAS}(agentId, value, 0, "iruvo.treaty", tag2, "", uri, termsHash) {
            emit FeedbackResult(jobId, agentId, true);
        } catch {
            emit FeedbackResult(jobId, agentId, false);
        }
    }

    function _checkAgent(address party, uint256 agentId) private view {
        if (agentId == 0) return;
        if (address(identity) == address(0)) revert AgentNotControlled();
        try identity.isAuthorizedOrOwner(party, agentId) returns (bool ok) {
            if (ok) return;
        } catch {}
        try identity.getAgentWallet(agentId) returns (address w) {
            if (w == party) return;
        } catch {}
        revert AgentNotControlled();
    }

    function _validSig(address signer, bytes32 digest, bytes calldata sig) private view returns (bool) {
        if (signer.code.length != 0) {
            (bool ok, bytes memory ret) = signer.staticcall(abi.encodeCall(IERC1271.isValidSignature, (digest, sig)));
            return ok && ret.length >= 32 && abi.decode(ret, (bytes4)) == IERC1271.isValidSignature.selector;
        }
        if (sig.length != 65) return false;
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        if (v != 27 && v != 28) return false;
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return false;
        address rec = ecrecover(digest, v, r, s);
        return rec != address(0) && rec == signer;
    }

    function _safeTransfer(address tkn, address to, uint256 amount) private {
        (bool ok, bytes memory ret) = tkn.call(abi.encodeWithSelector(0xa9059cbb, to, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }

    function _safeTransferFrom(address tkn, address from, address to, uint256 amount) private {
        (bool ok, bytes memory ret) = tkn.call(abi.encodeWithSelector(0x23b872dd, from, to, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }

    function _toString(uint256 v) private pure returns (string memory) {
        if (v == 0) return "0";
        uint256 len;
        for (uint256 x = v; x != 0; x /= 10) len++;
        bytes memory b = new bytes(len);
        while (v != 0) {
            b[--len] = bytes1(uint8(48 + (v % 10)));
            v /= 10;
        }
        return string(b);
    }
}
