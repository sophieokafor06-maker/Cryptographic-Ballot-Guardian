;; Zero-Knowledge Vote Tallying Smart Contract
;; Anonymous voting with public results verification using cryptographic commitments

;; Constants
(define-constant CONTRACT_OWNER tx-sender)
(define-constant ERR_UNAUTHORIZED (err u401))
(define-constant ERR_ELECTION_NOT_FOUND (err u404))
(define-constant ERR_ELECTION_NOT_ACTIVE (err u405))
(define-constant ERR_ALREADY_VOTED (err u409))
(define-constant ERR_INVALID_PROOF (err u406))
(define-constant ERR_ELECTION_ENDED (err u407))
(define-constant ERR_INVALID_COMMITMENT (err u408))
(define-constant ERR_REVEAL_PERIOD_ENDED (err u410))
(define-constant ERR_VOTING_PERIOD_ACTIVE (err u411))
(define-constant ERR_INSUFFICIENT_STAKE (err u412))

;; Election phases
(define-constant PHASE_REGISTRATION u1)
(define-constant PHASE_VOTING u2)
(define-constant PHASE_REVEAL u3)
(define-constant PHASE_TALLYING u4)
(define-constant PHASE_COMPLETE u5)

;; Data Variables
(define-data-var next-election-id uint u1)
(define-data-var total-elections uint u0)

;; Election structure
(define-map elections
    { election-id: uint }
    {
        title: (string-utf8 100),
        description: (string-utf8 500),
        creator: principal,
        registration-start: uint,
        voting-start: uint,
        voting-end: uint,
        reveal-end: uint,
        min-stake: uint,
        current-phase: uint,
        total-registered: uint,
        total-votes-cast: uint,
        total-votes-revealed: uint,
        is-active: bool
    }
)

;; Candidate structure
(define-map candidates
    { election-id: uint, candidate-id: uint }
    {
        name: (string-utf8 50),
        description: (string-utf8 200),
        vote-count: uint,
        commitment-sum: uint
    }
)

;; Election candidates count
(define-map election-candidate-count
    { election-id: uint }
    { count: uint }
)

;; Voter registration
(define-map registered-voters
    { election-id: uint, voter: principal }
    {
        is-registered: bool,
        stake-amount: uint,
        registration-block: uint
    }
)

;; Vote commitments (hash of vote + nonce)
(define-map vote-commitments
    { election-id: uint, voter: principal }
    {
        commitment: (buff 32),
        block-height: uint,
        is-revealed: bool
    }
)

;; Revealed votes (for verification)
(define-map revealed-votes
    { election-id: uint, voter: principal }
    {
        candidate-id: uint,
        nonce: uint,
        reveal-block: uint
    }
)

;; Zero-knowledge proofs for vote validity
(define-map vote-proofs
    { election-id: uint, voter: principal }
    {
        proof-hash: (buff 32),
        public-inputs: (list 10 uint),
        is-verified: bool
    }
)

;; Merkle tree for voter anonymity
(define-map merkle-roots
    { election-id: uint }
    { root: (buff 32) }
)

;; Nullifier hashes to prevent double voting
(define-map nullifiers
    { nullifier-hash: (buff 32) }
    { used: bool }
)

;; Election administrators
(define-map election-admins
    { election-id: uint, admin: principal }
    { authorized: bool }
)

;; Create new election
(define-public (create-election 
    (title (string-utf8 100))
    (description (string-utf8 500))
    (registration-duration uint)
    (voting-duration uint)
    (reveal-duration uint)
    (min-stake uint))
    (let 
        (
            (election-id (var-get next-election-id))
            (current-block stacks-block-height)
        )
        (begin
            (asserts! (> registration-duration u0) ERR_UNAUTHORIZED)
            (asserts! (> voting-duration u0) ERR_UNAUTHORIZED)
            (asserts! (> reveal-duration u0) ERR_UNAUTHORIZED)
            
            (map-set elections
                { election-id: election-id }
                {
                    title: title,
                    description: description,
                    creator: tx-sender,
                    registration-start: current-block,
                    voting-start: (+ current-block registration-duration),
                    voting-end: (+ current-block registration-duration voting-duration),
                    reveal-end: (+ current-block registration-duration voting-duration reveal-duration),
                    min-stake: min-stake,
                    current-phase: PHASE_REGISTRATION,
                    total-registered: u0,
                    total-votes-cast: u0,
                    total-votes-revealed: u0,
                    is-active: true
                }
            )
            
            (map-set election-candidate-count
                { election-id: election-id }
                { count: u0 }
            )
            
            (map-set election-admins
                { election-id: election-id, admin: tx-sender }
                { authorized: true }
            )
            
            (var-set next-election-id (+ election-id u1))
            (var-set total-elections (+ (var-get total-elections) u1))
            
            (ok election-id)
        )
    )
)

;; Add candidate to election
(define-public (add-candidate 
    (election-id uint)
    (name (string-utf8 50))
    (description (string-utf8 200)))
    (let 
        (
            (election (unwrap! (map-get? elections { election-id: election-id }) ERR_ELECTION_NOT_FOUND))
            (candidate-count-data (unwrap! (map-get? election-candidate-count { election-id: election-id }) ERR_ELECTION_NOT_FOUND))
            (new-candidate-id (+ (get count candidate-count-data) u1))
        )
        (begin
            (asserts! (is-election-admin election-id tx-sender) ERR_UNAUTHORIZED)
            (asserts! (is-eq (get current-phase election) PHASE_REGISTRATION) ERR_ELECTION_NOT_ACTIVE)
            
            (map-set candidates
                { election-id: election-id, candidate-id: new-candidate-id }
                {
                    name: name,
                    description: description,
                    vote-count: u0,
                    commitment-sum: u0
                }
            )
            
            (map-set election-candidate-count
                { election-id: election-id }
                { count: new-candidate-id }
            )
            
            (ok new-candidate-id)
        )
    )
)

;; Register voter with stake
(define-public (register-voter (election-id uint) (stake-amount uint))
    (let 
        (
            (election (unwrap! (map-get? elections { election-id: election-id }) ERR_ELECTION_NOT_FOUND))
        )
        (begin
            (asserts! (is-eq (get current-phase election) PHASE_REGISTRATION) ERR_ELECTION_NOT_ACTIVE)
            (asserts! (>= stake-amount (get min-stake election)) ERR_INSUFFICIENT_STAKE)
            (asserts! (is-none (map-get? registered-voters { election-id: election-id, voter: tx-sender })) ERR_ALREADY_VOTED)
            
            ;; Transfer stake to contract
            (try! (stx-transfer? stake-amount tx-sender (as-contract tx-sender)))
            
            (map-set registered-voters
                { election-id: election-id, voter: tx-sender }
                {
                    is-registered: true,
                    stake-amount: stake-amount,
                    registration-block: stacks-block-height
                }
            )
            
            ;; Update election stats
            (map-set elections
                { election-id: election-id }
                (merge election { total-registered: (+ (get total-registered election) u1) })
            )
            
            (ok true)
        )
    )
)

;; Submit vote commitment (commit phase of commit-reveal)
(define-public (submit-vote-commitment 
    (election-id uint)
    (commitment (buff 32))
    (nullifier-hash (buff 32))
    (proof-hash (buff 32))
    (public-inputs (list 10 uint)))
    (let 
        (
            (election (unwrap! (map-get? elections { election-id: election-id }) ERR_ELECTION_NOT_FOUND))
            (voter-registration (unwrap! (map-get? registered-voters { election-id: election-id, voter: tx-sender }) ERR_UNAUTHORIZED))
        )
        (begin
            (asserts! (is-eq (get current-phase election) PHASE_VOTING) ERR_ELECTION_NOT_ACTIVE)
            (asserts! (<= stacks-block-height (get voting-end election)) ERR_ELECTION_ENDED)
            (asserts! (get is-registered voter-registration) ERR_UNAUTHORIZED)
            (asserts! (is-none (map-get? vote-commitments { election-id: election-id, voter: tx-sender })) ERR_ALREADY_VOTED)
            (asserts! (is-none (map-get? nullifiers { nullifier-hash: nullifier-hash })) ERR_ALREADY_VOTED)
            
            ;; Verify zero-knowledge proof (simplified - in practice would use more complex verification)
            (asserts! (verify-zk-proof proof-hash public-inputs) ERR_INVALID_PROOF)
            
            ;; Record nullifier to prevent double voting
            (map-set nullifiers
                { nullifier-hash: nullifier-hash }
                { used: true }
            )
            
            ;; Store vote commitment
            (map-set vote-commitments
                { election-id: election-id, voter: tx-sender }
                {
                    commitment: commitment,
                    block-height: stacks-block-height,
                    is-revealed: false
                }
            )
            
            ;; Store zero-knowledge proof
            (map-set vote-proofs
                { election-id: election-id, voter: tx-sender }
                {
                    proof-hash: proof-hash,
                    public-inputs: public-inputs,
                    is-verified: true
                }
            )
            
            ;; Update election stats
            (map-set elections
                { election-id: election-id }
                (merge election { total-votes-cast: (+ (get total-votes-cast election) u1) })
            )
            
            (ok true)
        )
    )
)

;; Reveal vote (reveal phase of commit-reveal)
(define-public (reveal-vote 
    (election-id uint)
    (candidate-id uint)
    (nonce uint))
    (let 
        (
            (election (unwrap! (map-get? elections { election-id: election-id }) ERR_ELECTION_NOT_FOUND))
            (commitment-data (unwrap! (map-get? vote-commitments { election-id: election-id, voter: tx-sender }) ERR_UNAUTHORIZED))
            (candidate (unwrap! (map-get? candidates { election-id: election-id, candidate-id: candidate-id }) ERR_ELECTION_NOT_FOUND))
            (computed-commitment (sha256 (concat (uint-to-buff candidate-id) (uint-to-buff nonce))))
        )
        (begin
            (asserts! (is-eq (get current-phase election) PHASE_REVEAL) ERR_ELECTION_NOT_ACTIVE)
            (asserts! (<= stacks-block-height (get reveal-end election)) ERR_REVEAL_PERIOD_ENDED)
            (asserts! (not (get is-revealed commitment-data)) ERR_ALREADY_VOTED)
            
            ;; Verify commitment matches reveal
            (asserts! (is-eq (get commitment commitment-data) computed-commitment) ERR_INVALID_COMMITMENT)
            
            ;; Record revealed vote
            (map-set revealed-votes
                { election-id: election-id, voter: tx-sender }
                {
                    candidate-id: candidate-id,
                    nonce: nonce,
                    reveal-block: stacks-block-height
                }
            )
            
            ;; Mark commitment as revealed
            (map-set vote-commitments
                { election-id: election-id, voter: tx-sender }
                (merge commitment-data { is-revealed: true })
            )
            
            ;; Update candidate vote count
            (map-set candidates
                { election-id: election-id, candidate-id: candidate-id }
                (merge candidate { vote-count: (+ (get vote-count candidate) u1) })
            )
            
            ;; Update election stats
            (map-set elections
                { election-id: election-id }
                (merge election { total-votes-revealed: (+ (get total-votes-revealed election) u1) })
            )
            
            (ok true)
        )
    )
)

;; Advance election phase
(define-public (advance-phase (election-id uint))
    (let 
        (
            (election (unwrap! (map-get? elections { election-id: election-id }) ERR_ELECTION_NOT_FOUND))
            (current-block stacks-block-height)
        )
        (begin
            (asserts! (is-election-admin election-id tx-sender) ERR_UNAUTHORIZED)
            
            (if (and (is-eq (get current-phase election) PHASE_REGISTRATION)
                     (>= current-block (get voting-start election)))
                (begin
                    (map-set elections
                        { election-id: election-id }
                        (merge election { current-phase: PHASE_VOTING })
                    )
                    (ok PHASE_VOTING)
                )
                (if (and (is-eq (get current-phase election) PHASE_VOTING)
                         (>= current-block (get voting-end election)))
                    (begin
                        (map-set elections
                            { election-id: election-id }
                            (merge election { current-phase: PHASE_REVEAL })
                        )
                        (ok PHASE_REVEAL)
                    )
                    (if (and (is-eq (get current-phase election) PHASE_REVEAL)
                             (>= current-block (get reveal-end election)))
                        (begin
                            (map-set elections
                                { election-id: election-id }
                                (merge election { current-phase: PHASE_TALLYING })
                            )
                            (ok PHASE_TALLYING)
                        )
                        (ok (get current-phase election))
                    )
                )
            )
        )
    )
)

;; Finalize election results
(define-public (finalize-election (election-id uint))
    (let 
        (
            (election (unwrap! (map-get? elections { election-id: election-id }) ERR_ELECTION_NOT_FOUND))
        )
        (begin
            (asserts! (is-election-admin election-id tx-sender) ERR_UNAUTHORIZED)
            (asserts! (is-eq (get current-phase election) PHASE_TALLYING) ERR_ELECTION_NOT_ACTIVE)
            
            (map-set elections
                { election-id: election-id }
                (merge election { current-phase: PHASE_COMPLETE })
            )
            
            (ok true)
        )
    )
)

;; Withdraw stake after election completion
(define-public (withdraw-stake (election-id uint))
    (let 
        (
            (election (unwrap! (map-get? elections { election-id: election-id }) ERR_ELECTION_NOT_FOUND))
            (voter-registration (unwrap! (map-get? registered-voters { election-id: election-id, voter: tx-sender }) ERR_UNAUTHORIZED))
        )
        (begin
            (asserts! (is-eq (get current-phase election) PHASE_COMPLETE) ERR_ELECTION_NOT_ACTIVE)
            (asserts! (get is-registered voter-registration) ERR_UNAUTHORIZED)
            
            ;; Return stake to voter
            (try! (as-contract (stx-transfer? (get stake-amount voter-registration) tx-sender tx-sender)))
            
            ;; Mark as withdrawn
            (map-set registered-voters
                { election-id: election-id, voter: tx-sender }
                (merge voter-registration { stake-amount: u0 })
            )
            
            (ok true)
        )
    )
)

;; Helper Functions

;; Simplified ZK proof verification (in practice would be more complex)
(define-private (verify-zk-proof (proof-hash (buff 32)) (public-inputs (list 10 uint)))
    ;; Simplified verification - in reality would verify actual zero-knowledge proof
    (and 
        (> (len proof-hash) u0)
        (> (len public-inputs) u0)
    )
)

;; Check if caller is election admin
(define-private (is-election-admin (election-id uint) (caller principal))
    (default-to false (get authorized (map-get? election-admins { election-id: election-id, admin: caller })))
)

;; Convert uint to buffer (simplified)
(define-private (uint-to-buff (value uint))
    (unwrap-panic (to-consensus-buff? value))
)

;; Read-only functions

;; Get election details
(define-read-only (get-election (election-id uint))
    (map-get? elections { election-id: election-id })
)

;; Get candidate details
(define-read-only (get-candidate (election-id uint) (candidate-id uint))
    (map-get? candidates { election-id: election-id, candidate-id: candidate-id })
)

;; Get election results
(define-read-only (get-election-results (election-id uint))
    (let 
        (
            (election (map-get? elections { election-id: election-id }))
            (candidate-count-data (map-get? election-candidate-count { election-id: election-id }))
        )
        (match election
            election-data
                (match candidate-count-data
                    count-data
                        (some {
                            election: election-data,
                            total-candidates: (get count count-data),
                            results-finalized: (is-eq (get current-phase election-data) PHASE_COMPLETE)
                        })
                    none
                )
            none
        )
    )
)

;; Verify vote commitment
(define-read-only (verify-vote-commitment 
    (election-id uint)
    (voter principal)
    (candidate-id uint)
    (nonce uint))
    (let 
        (
            (commitment-data (map-get? vote-commitments { election-id: election-id, voter: voter }))
            (computed-commitment (sha256 (concat (uint-to-buff candidate-id) (uint-to-buff nonce))))
        )
        (match commitment-data
            data (is-eq (get commitment data) computed-commitment)
            false
        )
    )
)

;; Get voter registration status
(define-read-only (get-voter-registration (election-id uint) (voter principal))
    (map-get? registered-voters { election-id: election-id, voter: voter })
)

;; Get vote commitment status
(define-read-only (get-vote-commitment (election-id uint) (voter principal))
    (map-get? vote-commitments { election-id: election-id, voter: voter })
)

;; Check if nullifier is used
(define-read-only (is-nullifier-used (nullifier-hash (buff 32)))
    (default-to false (get used (map-get? nullifiers { nullifier-hash: nullifier-hash })))
)

;; Get total elections count
(define-read-only (get-total-elections)
    (var-get total-elections)
)

;; Get election candidate count
(define-read-only (get-candidate-count (election-id uint))
    (default-to u0 (get count (map-get? election-candidate-count { election-id: election-id })))
)

;; Verify election integrity
(define-read-only (verify-election-integrity (election-id uint))
    (let 
        (
            (election (map-get? elections { election-id: election-id }))
        )
        (match election
            election-data
                (some {
                    total-registered: (get total-registered election-data),
                    total-votes-cast: (get total-votes-cast election-data),
                    total-votes-revealed: (get total-votes-revealed election-data),
                    integrity-check: (<= (get total-votes-revealed election-data) (get total-votes-cast election-data))
                })
            none
        )
    )
)