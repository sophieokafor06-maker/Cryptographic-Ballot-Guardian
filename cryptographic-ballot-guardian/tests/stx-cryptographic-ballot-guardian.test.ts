import { describe, expect, it } from "vitest";

// Mock Clarity contract functions and constants
const mockContract = {
  // Constants
  PHASE_REGISTRATION: 1,
  PHASE_VOTING: 2,
  PHASE_REVEAL: 3,
  PHASE_TALLYING: 4,
  PHASE_COMPLETE: 5,

  ERR_UNAUTHORIZED: { type: "error", value: 401 },
  ERR_ELECTION_NOT_FOUND: { type: "error", value: 404 },
  ERR_ELECTION_NOT_ACTIVE: { type: "error", value: 405 },
  ERR_ALREADY_VOTED: { type: "error", value: 409 },
  ERR_INVALID_PROOF: { type: "error", value: 406 },
  ERR_ELECTION_ENDED: { type: "error", value: 407 },
  ERR_INVALID_COMMITMENT: { type: "error", value: 408 },
  ERR_REVEAL_PERIOD_ENDED: { type: "error", value: 410 },
  ERR_VOTING_PERIOD_ACTIVE: { type: "error", value: 411 },
  ERR_INSUFFICIENT_STAKE: { type: "error", value: 412 },

  // Mock data storage
  elections: new Map(),
  candidates: new Map(),
  electionCandidateCount: new Map(),
  registeredVoters: new Map(),
  voteCommitments: new Map(),
  revealedVotes: new Map(),
  voteProofs: new Map(),
  nullifiers: new Map(),
  electionAdmins: new Map(),

  nextElectionId: 1,
  totalElections: 0,
  currentBlockHeight: 1000,

  // Helper functions
  createElectionKey(electionId) {
    return `election-${electionId}`;
  },

  createCandidateKey(electionId, candidateId) {
    return `election-${electionId}-candidate-${candidateId}`;
  },

  createVoterKey(electionId, voter) {
    return `election-${electionId}-voter-${voter}`;
  },

  sha256(data) {
    // Mock SHA256 - in real implementation would use actual crypto
    return `hash-${data}`;
  },

  uint_to_buff(value) {
    return `buff-${value}`;
  },

  concat(buff1, buff2) {
    return `${buff1}-${buff2}`;
  },

  // Contract functions
  createElection(
    title,
    description,
    registrationDuration,
    votingDuration,
    revealDuration,
    minStake,
    creator
  ) {
    if (
      registrationDuration <= 0 ||
      votingDuration <= 0 ||
      revealDuration <= 0
    ) {
      return this.ERR_UNAUTHORIZED;
    }

    const electionId = this.nextElectionId;
    const currentBlock = this.currentBlockHeight;

    const election = {
      title,
      description,
      creator,
      registrationStart: currentBlock,
      votingStart: currentBlock + registrationDuration,
      votingEnd: currentBlock + registrationDuration + votingDuration,
      revealEnd:
        currentBlock + registrationDuration + votingDuration + revealDuration,
      minStake,
      currentPhase: this.PHASE_REGISTRATION,
      totalRegistered: 0,
      totalVotesCast: 0,
      totalVotesRevealed: 0,
      isActive: true,
    };

    this.elections.set(this.createElectionKey(electionId), election);
    this.electionCandidateCount.set(this.createElectionKey(electionId), {
      count: 0,
    });
    this.electionAdmins.set(`election-${electionId}-admin-${creator}`, {
      authorized: true,
    });

    this.nextElectionId++;
    this.totalElections++;

    return { type: "ok", value: electionId };
  },

  addCandidate(electionId, name, description, caller) {
    const election = this.elections.get(this.createElectionKey(electionId));
    if (!election) return this.ERR_ELECTION_NOT_FOUND;

    if (!this.isElectionAdmin(electionId, caller)) return this.ERR_UNAUTHORIZED;
    if (election.currentPhase !== this.PHASE_REGISTRATION)
      return this.ERR_ELECTION_NOT_ACTIVE;

    const candidateCountData = this.electionCandidateCount.get(
      this.createElectionKey(electionId)
    );
    const newCandidateId = candidateCountData.count + 1;

    const candidate = {
      name,
      description,
      voteCount: 0,
      commitmentSum: 0,
    };

    this.candidates.set(
      this.createCandidateKey(electionId, newCandidateId),
      candidate
    );
    this.electionCandidateCount.set(this.createElectionKey(electionId), {
      count: newCandidateId,
    });

    return { type: "ok", value: newCandidateId };
  },

  registerVoter(electionId, stakeAmount, voter) {
    const election = this.elections.get(this.createElectionKey(electionId));
    if (!election) return this.ERR_ELECTION_NOT_FOUND;

    if (election.currentPhase !== this.PHASE_REGISTRATION)
      return this.ERR_ELECTION_NOT_ACTIVE;
    if (stakeAmount < election.minStake) return this.ERR_INSUFFICIENT_STAKE;

    const voterKey = this.createVoterKey(electionId, voter);
    if (this.registeredVoters.has(voterKey)) return this.ERR_ALREADY_VOTED;

    const registration = {
      isRegistered: true,
      stakeAmount,
      registrationBlock: this.currentBlockHeight,
    };

    this.registeredVoters.set(voterKey, registration);
    election.totalRegistered++;

    return { type: "ok", value: true };
  },

  submitVoteCommitment(
    electionId,
    commitment,
    nullifierHash,
    proofHash,
    publicInputs,
    voter
  ) {
    const election = this.elections.get(this.createElectionKey(electionId));
    if (!election) return this.ERR_ELECTION_NOT_FOUND;

    if (election.currentPhase !== this.PHASE_VOTING)
      return this.ERR_ELECTION_NOT_ACTIVE;
    if (this.currentBlockHeight > election.votingEnd)
      return this.ERR_ELECTION_ENDED;

    const voterKey = this.createVoterKey(electionId, voter);
    const voterRegistration = this.registeredVoters.get(voterKey);
    if (!voterRegistration || !voterRegistration.isRegistered)
      return this.ERR_UNAUTHORIZED;

    if (this.voteCommitments.has(voterKey)) return this.ERR_ALREADY_VOTED;
    if (this.nullifiers.has(nullifierHash)) return this.ERR_ALREADY_VOTED;

    if (!this.verifyZkProof(proofHash, publicInputs))
      return this.ERR_INVALID_PROOF;

    this.nullifiers.set(nullifierHash, { used: true });

    const voteCommitment = {
      commitment,
      blockHeight: this.currentBlockHeight,
      isRevealed: false,
    };

    this.voteCommitments.set(voterKey, voteCommitment);

    const voteProof = {
      proofHash,
      publicInputs,
      isVerified: true,
    };

    this.voteProofs.set(voterKey, voteProof);
    election.totalVotesCast++;

    return { type: "ok", value: true };
  },

  revealVote(electionId, candidateId, nonce, voter) {
    const election = this.elections.get(this.createElectionKey(electionId));
    if (!election) return this.ERR_ELECTION_NOT_FOUND;

    if (election.currentPhase !== this.PHASE_REVEAL)
      return this.ERR_ELECTION_NOT_ACTIVE;
    if (this.currentBlockHeight > election.revealEnd)
      return this.ERR_REVEAL_PERIOD_ENDED;

    const voterKey = this.createVoterKey(electionId, voter);
    const commitmentData = this.voteCommitments.get(voterKey);
    if (!commitmentData) return this.ERR_UNAUTHORIZED;
    if (commitmentData.isRevealed) return this.ERR_ALREADY_VOTED;

    const candidate = this.candidates.get(
      this.createCandidateKey(electionId, candidateId)
    );
    if (!candidate) return this.ERR_ELECTION_NOT_FOUND;

    const computedCommitment = this.sha256(
      this.concat(this.uint_to_buff(candidateId), this.uint_to_buff(nonce))
    );

    if (commitmentData.commitment !== computedCommitment)
      return this.ERR_INVALID_COMMITMENT;

    const revealedVote = {
      candidateId,
      nonce,
      revealBlock: this.currentBlockHeight,
    };

    this.revealedVotes.set(voterKey, revealedVote);
    commitmentData.isRevealed = true;
    candidate.voteCount++;
    election.totalVotesRevealed++;

    return { type: "ok", value: true };
  },

  advancePhase(electionId, caller) {
    const election = this.elections.get(this.createElectionKey(electionId));
    if (!election) return this.ERR_ELECTION_NOT_FOUND;

    if (!this.isElectionAdmin(electionId, caller)) return this.ERR_UNAUTHORIZED;

    const currentBlock = this.currentBlockHeight;

    if (
      election.currentPhase === this.PHASE_REGISTRATION &&
      currentBlock >= election.votingStart
    ) {
      election.currentPhase = this.PHASE_VOTING;
      return { type: "ok", value: this.PHASE_VOTING };
    } else if (
      election.currentPhase === this.PHASE_VOTING &&
      currentBlock >= election.votingEnd
    ) {
      election.currentPhase = this.PHASE_REVEAL;
      return { type: "ok", value: this.PHASE_REVEAL };
    } else if (
      election.currentPhase === this.PHASE_REVEAL &&
      currentBlock >= election.revealEnd
    ) {
      election.currentPhase = this.PHASE_TALLYING;
      return { type: "ok", value: this.PHASE_TALLYING };
    }

    return { type: "ok", value: election.currentPhase };
  },

  finalizeElection(electionId, caller) {
    const election = this.elections.get(this.createElectionKey(electionId));
    if (!election) return this.ERR_ELECTION_NOT_FOUND;

    if (!this.isElectionAdmin(electionId, caller)) return this.ERR_UNAUTHORIZED;
    if (election.currentPhase !== this.PHASE_TALLYING)
      return this.ERR_ELECTION_NOT_ACTIVE;

    election.currentPhase = this.PHASE_COMPLETE;
    return { type: "ok", value: true };
  },

  withdrawStake(electionId, voter) {
    const election = this.elections.get(this.createElectionKey(electionId));
    if (!election) return this.ERR_ELECTION_NOT_FOUND;

    if (election.currentPhase !== this.PHASE_COMPLETE)
      return this.ERR_ELECTION_NOT_ACTIVE;

    const voterKey = this.createVoterKey(electionId, voter);
    const voterRegistration = this.registeredVoters.get(voterKey);
    if (!voterRegistration || !voterRegistration.isRegistered)
      return this.ERR_UNAUTHORIZED;

    voterRegistration.stakeAmount = 0;
    return { type: "ok", value: true };
  },

  // Helper functions
  verifyZkProof(proofHash, publicInputs) {
    return (
      proofHash &&
      proofHash.length > 0 &&
      publicInputs &&
      publicInputs.length > 0
    );
  },

  isElectionAdmin(electionId, caller) {
    const adminKey = `election-${electionId}-admin-${caller}`;
    const admin = this.electionAdmins.get(adminKey);
    return admin && admin.authorized;
  },

  // Read-only functions
  getElection(electionId) {
    return this.elections.get(this.createElectionKey(electionId)) || null;
  },

  getCandidate(electionId, candidateId) {
    return (
      this.candidates.get(this.createCandidateKey(electionId, candidateId)) ||
      null
    );
  },

  getElectionResults(electionId) {
    const election = this.getElection(electionId);
    const candidateCount = this.electionCandidateCount.get(
      this.createElectionKey(electionId)
    );

    if (!election || !candidateCount) return null;

    return {
      election,
      totalCandidates: candidateCount.count,
      resultsFinalized: election.currentPhase === this.PHASE_COMPLETE,
    };
  },

  verifyVoteCommitment(electionId, voter, candidateId, nonce) {
    const voterKey = this.createVoterKey(electionId, voter);
    const commitmentData = this.voteCommitments.get(voterKey);

    if (!commitmentData) return false;

    const computedCommitment = this.sha256(
      this.concat(this.uint_to_buff(candidateId), this.uint_to_buff(nonce))
    );

    return commitmentData.commitment === computedCommitment;
  },

  getVoterRegistration(electionId, voter) {
    return (
      this.registeredVoters.get(this.createVoterKey(electionId, voter)) || null
    );
  },

  getVoteCommitment(electionId, voter) {
    return (
      this.voteCommitments.get(this.createVoterKey(electionId, voter)) || null
    );
  },

  isNullifierUsed(nullifierHash) {
    const nullifier = this.nullifiers.get(nullifierHash);
    return nullifier ? nullifier.used : false;
  },

  getTotalElections() {
    return this.totalElections;
  },

  getCandidateCount(electionId) {
    const candidateCount = this.electionCandidateCount.get(
      this.createElectionKey(electionId)
    );
    return candidateCount ? candidateCount.count : 0;
  },

  verifyElectionIntegrity(electionId) {
    const election = this.getElection(electionId);
    if (!election) return null;

    return {
      totalRegistered: election.totalRegistered,
      totalVotesCast: election.totalVotesCast,
      totalVotesRevealed: election.totalVotesRevealed,
      integrityCheck: election.totalVotesRevealed <= election.totalVotesCast,
    };
  },

  // Test utility functions
  reset() {
    this.elections.clear();
    this.candidates.clear();
    this.electionCandidateCount.clear();
    this.registeredVoters.clear();
    this.voteCommitments.clear();
    this.revealedVotes.clear();
    this.voteProofs.clear();
    this.nullifiers.clear();
    this.electionAdmins.clear();
    this.nextElectionId = 1;
    this.totalElections = 0;
    this.currentBlockHeight = 1000;
  },

  advanceBlocks(blocks) {
    this.currentBlockHeight += blocks;
  },
};

describe("Zero-Knowledge Voting Smart Contract", () => {
  const creator = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
  const voter1 = "SP2KAF9RF86PVX3NEE27DFV1CQX0T4WGR41X3S45C";
  const voter2 = "SP2PABAF9FTAJYNFZH93XENAJ8FVY99RRM50D2JG9";
  const voter3 = "SP2Q5T4QWV4B8NQHF8YJ9V7XFQTQJ8G6KLV3R5A7";

  beforeEach(() => {
    mockContract.reset();
  });

  describe("Election Creation", () => {
    it("should create a new election successfully", () => {
      const result = mockContract.createElection(
        "Presidential Election",
        "Vote for the next president",
        100, // registration duration
        200, // voting duration
        100, // reveal duration
        1000, // min stake
        creator
      );

      expect(result.type).toBe("ok");
      expect(result.value).toBe(1);

      const election = mockContract.getElection(1);
      expect(election).toBeTruthy();
      expect(election.title).toBe("Presidential Election");
      expect(election.creator).toBe(creator);
      expect(election.currentPhase).toBe(mockContract.PHASE_REGISTRATION);
      expect(election.minStake).toBe(1000);
    });

    it("should reject election with invalid duration parameters", () => {
      const result = mockContract.createElection(
        "Invalid Election",
        "Invalid election test",
        0, // invalid registration duration
        200,
        100,
        1000,
        creator
      );

      expect(result.type).toBe("error");
      expect(result.value).toBe(401);
    });

    it("should increment election ID for multiple elections", () => {
      const result1 = mockContract.createElection(
        "Election 1",
        "First",
        100,
        200,
        100,
        1000,
        creator
      );
      const result2 = mockContract.createElection(
        "Election 2",
        "Second",
        100,
        200,
        100,
        1000,
        creator
      );

      expect(result1.value).toBe(1);
      expect(result2.value).toBe(2);
      expect(mockContract.getTotalElections()).toBe(2);
    });
  });

  describe("Candidate Management", () => {
    let electionId;

    beforeEach(() => {
      const result = mockContract.createElection(
        "Test Election",
        "Test",
        100,
        200,
        100,
        1000,
        creator
      );
      electionId = result.value;
    });

    it("should add a candidate successfully", () => {
      const result = mockContract.addCandidate(
        electionId,
        "Alice",
        "Candidate Alice",
        creator
      );

      expect(result.type).toBe("ok");
      expect(result.value).toBe(1);

      const candidate = mockContract.getCandidate(electionId, 1);
      expect(candidate).toBeTruthy();
      expect(candidate.name).toBe("Alice");
      expect(candidate.voteCount).toBe(0);
    });

    it("should reject adding candidate by non-admin", () => {
      const result = mockContract.addCandidate(
        electionId,
        "Bob",
        "Candidate Bob",
        voter1
      );

      expect(result.type).toBe("error");
      expect(result.value).toBe(401);
    });

    it("should reject adding candidate after registration phase", () => {
      // Advance to voting phase
      mockContract.advanceBlocks(100);
      mockContract.advancePhase(electionId, creator);

      const result = mockContract.addCandidate(
        electionId,
        "Charlie",
        "Candidate Charlie",
        creator
      );

      expect(result.type).toBe("error");
      expect(result.value).toBe(405);
    });

    it("should add multiple candidates and track count", () => {
      mockContract.addCandidate(
        electionId,
        "Alice",
        "First candidate",
        creator
      );
      mockContract.addCandidate(electionId, "Bob", "Second candidate", creator);
      mockContract.addCandidate(
        electionId,
        "Charlie",
        "Third candidate",
        creator
      );

      expect(mockContract.getCandidateCount(electionId)).toBe(3);
    });
  });

  describe("Voter Registration", () => {
    let electionId;

    beforeEach(() => {
      const result = mockContract.createElection(
        "Test Election",
        "Test",
        100,
        200,
        100,
        1000,
        creator
      );
      electionId = result.value;
    });

    it("should register voter with sufficient stake", () => {
      const result = mockContract.registerVoter(electionId, 1500, voter1);

      expect(result.type).toBe("ok");
      expect(result.value).toBe(true);

      const registration = mockContract.getVoterRegistration(
        electionId,
        voter1
      );
      expect(registration).toBeTruthy();
      expect(registration.isRegistered).toBe(true);
      expect(registration.stakeAmount).toBe(1500);
    });

    it("should reject registration with insufficient stake", () => {
      const result = mockContract.registerVoter(electionId, 500, voter1);

      expect(result.type).toBe("error");
      expect(result.value).toBe(412);
    });

    it("should reject duplicate registration", () => {
      mockContract.registerVoter(electionId, 1500, voter1);
      const result = mockContract.registerVoter(electionId, 1500, voter1);

      expect(result.type).toBe("error");
      expect(result.value).toBe(409);
    });

    it("should reject registration outside registration phase", () => {
      // Advance to voting phase
      mockContract.advanceBlocks(100);
      mockContract.advancePhase(electionId, creator);

      const result = mockContract.registerVoter(electionId, 1500, voter1);

      expect(result.type).toBe("error");
      expect(result.value).toBe(405);
    });

    it("should update election registered voter count", () => {
      mockContract.registerVoter(electionId, 1500, voter1);
      mockContract.registerVoter(electionId, 2000, voter2);

      const election = mockContract.getElection(electionId);
      expect(election.totalRegistered).toBe(2);
    });
  });

  describe("Vote Commitment Phase", () => {
    let electionId;

    beforeEach(() => {
      const result = mockContract.createElection(
        "Test Election",
        "Test",
        100,
        200,
        100,
        1000,
        creator
      );
      electionId = result.value;

      // Add candidates
      mockContract.addCandidate(
        electionId,
        "Alice",
        "Candidate Alice",
        creator
      );
      mockContract.addCandidate(electionId, "Bob", "Candidate Bob", creator);

      // Register voters
      mockContract.registerVoter(electionId, 1500, voter1);
      mockContract.registerVoter(electionId, 2000, voter2);

      // Advance to voting phase
      mockContract.advanceBlocks(100);
      mockContract.advancePhase(electionId, creator);
    });

    it("should submit vote commitment successfully", () => {
      const commitment = "commitment-hash-1";
      const nullifierHash = "nullifier-1";
      const proofHash = "proof-hash-1";
      const publicInputs = [1, 2, 3];

      const result = mockContract.submitVoteCommitment(
        electionId,
        commitment,
        nullifierHash,
        proofHash,
        publicInputs,
        voter1
      );

      expect(result.type).toBe("ok");
      expect(result.value).toBe(true);

      const voteCommitment = mockContract.getVoteCommitment(electionId, voter1);
      expect(voteCommitment).toBeTruthy();
      expect(voteCommitment.commitment).toBe(commitment);
      expect(voteCommitment.isRevealed).toBe(false);
    });

    it("should reject commitment from unregistered voter", () => {
      const result = mockContract.submitVoteCommitment(
        electionId,
        "commitment",
        "nullifier",
        "proof",
        [1, 2, 3],
        voter3
      );

      expect(result.type).toBe("error");
      expect(result.value).toBe(401);
    });

    it("should reject duplicate commitment", () => {
      mockContract.submitVoteCommitment(
        electionId,
        "commitment-1",
        "nullifier-1",
        "proof-1",
        [1, 2, 3],
        voter1
      );

      const result = mockContract.submitVoteCommitment(
        electionId,
        "commitment-2",
        "nullifier-2",
        "proof-2",
        [4, 5, 6],
        voter1
      );

      expect(result.type).toBe("error");
      expect(result.value).toBe(409);
    });

    it("should reject commitment with reused nullifier", () => {
      const nullifierHash = "same-nullifier";

      mockContract.submitVoteCommitment(
        electionId,
        "commitment-1",
        nullifierHash,
        "proof-1",
        [1, 2, 3],
        voter1
      );

      const result = mockContract.submitVoteCommitment(
        electionId,
        "commitment-2",
        nullifierHash,
        "proof-2",
        [4, 5, 6],
        voter2
      );

      expect(result.type).toBe("error");
      expect(result.value).toBe(409);
    });

    it("should reject commitment outside voting phase", () => {
      // Advance to reveal phase
      mockContract.advanceBlocks(200);
      mockContract.advancePhase(electionId, creator);

      const result = mockContract.submitVoteCommitment(
        electionId,
        "commitment",
        "nullifier",
        "proof",
        [1, 2, 3],
        voter1
      );

      expect(result.type).toBe("error");
      expect(result.value).toBe(405);
    });

    it("should update election vote cast count", () => {
      mockContract.submitVoteCommitment(
        electionId,
        "commitment-1",
        "nullifier-1",
        "proof-1",
        [1, 2, 3],
        voter1
      );
      mockContract.submitVoteCommitment(
        electionId,
        "commitment-2",
        "nullifier-2",
        "proof-2",
        [4, 5, 6],
        voter2
      );

      const election = mockContract.getElection(electionId);
      expect(election.totalVotesCast).toBe(2);
    });

    it("should track nullifier usage", () => {
      const nullifierHash = "test-nullifier";

      mockContract.submitVoteCommitment(
        electionId,
        "commitment",
        nullifierHash,
        "proof",
        [1, 2, 3],
        voter1
      );

      expect(mockContract.isNullifierUsed(nullifierHash)).toBe(true);
      expect(mockContract.isNullifierUsed("unused-nullifier")).toBe(false);
    });
  });

  describe("Vote Reveal Phase", () => {
    let electionId;

    beforeEach(() => {
      const result = mockContract.createElection(
        "Test Election",
        "Test",
        100,
        200,
        100,
        1000,
        creator
      );
      electionId = result.value;

      // Setup election
      mockContract.addCandidate(
        electionId,
        "Alice",
        "Candidate Alice",
        creator
      );
      mockContract.addCandidate(electionId, "Bob", "Candidate Bob", creator);

      mockContract.registerVoter(electionId, 1500, voter1);
      mockContract.registerVoter(electionId, 2000, voter2);

      // Advance to voting phase and submit commitments
      mockContract.advanceBlocks(100);
      mockContract.advancePhase(electionId, creator);

      mockContract.submitVoteCommitment(
        electionId,
        "hash-buff-1-buff-123",
        "nullifier-1",
        "proof-1",
        [1, 2, 3],
        voter1
      );
      mockContract.submitVoteCommitment(
        electionId,
        "hash-buff-2-buff-456",
        "nullifier-2",
        "proof-2",
        [4, 5, 6],
        voter2
      );

      // Advance to reveal phase
      mockContract.advanceBlocks(200);
      mockContract.advancePhase(electionId, creator);
    });

    it("should reveal vote successfully", () => {
      const result = mockContract.revealVote(electionId, 1, 123, voter1);

      expect(result.type).toBe("ok");
      expect(result.value).toBe(true);

      const candidate = mockContract.getCandidate(electionId, 1);
      expect(candidate.voteCount).toBe(1);

      const election = mockContract.getElection(electionId);
      expect(election.totalVotesRevealed).toBe(1);
    });

    it("should reject reveal with invalid commitment", () => {
      const result = mockContract.revealVote(electionId, 1, 999, voter1); // Wrong nonce

      expect(result.type).toBe("error");
      expect(result.value).toBe(408);
    });

    it("should reject duplicate reveal", () => {
      mockContract.revealVote(electionId, 1, 123, voter1);
      const result = mockContract.revealVote(electionId, 1, 123, voter1);

      expect(result.type).toBe("error");
      expect(result.value).toBe(409);
    });

    it("should reject reveal outside reveal phase", () => {
      // Advance past reveal phase
      mockContract.advanceBlocks(100);
      mockContract.advancePhase(electionId, creator);

      const result = mockContract.revealVote(electionId, 1, 123, voter1);

      expect(result.type).toBe("error");
      expect(result.value).toBe(405);
    });

    it("should verify vote commitment correctly", () => {
      mockContract.revealVote(electionId, 1, 123, voter1);

      const isValid = mockContract.verifyVoteCommitment(
        electionId,
        voter1,
        1,
        123
      );
      expect(isValid).toBe(true);

      const isInvalid = mockContract.verifyVoteCommitment(
        electionId,
        voter1,
        2,
        123
      );
      expect(isInvalid).toBe(false);
    });
  });
});
